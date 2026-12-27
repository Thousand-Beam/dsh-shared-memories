/**
 * dsh-shared-memories — 快照引擎
 * ---------------------------------------------------------------------------
 * "停机即快照，开机即还原" 的写半边。三步流水线：
 *
 *   capture() → commit() → rotate()
 *
 * 关键约束：
 *   - **capture 只读仓库、不改状态**：它把当前所有状态文件（journal / persona /
 *     rules / state）逐个算 sha256，写进 `snapshots/<id>/manifest.json`。
 *   - **commit 才产生 git 历史**，并且一定打 tag（`snap/<snapshotId>`），
 *     因为"回退到某个版本"在体验上必须是**一次点击**，不能让用户面对 commit hash。
 *   - **rotate 是滑窗**：保留最近 N 个，Pin 的永不清；删 tag 的同时删目录，
 *     否则仓库会随着时间无限膨胀（tag 删了文件还在，那是假清理）。
 */

import { mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import type { Dirent } from 'node:fs'
import { join, resolve } from 'node:path'
import { SCHEMA_VERSION } from '../storage/schema.js'
import type { SkillBinding } from '../../shared/skills.js'
import { normalizeBindings } from '../../shared/skills.js'
import type { UserProfile } from '../../shared/user-profile.js'
import type { PersonaIdentity } from '../../shared/persona-identity.js'
import type { Journal } from '../../shared/journal.js'
import {
  assertGitOk,
  backoffDelay,
  defaultSleep,
  type GitRunner,
  type SleepFn,
} from './git.js'
import {
  hashFile,
  readManifest,
  readPinned,
  snapshotIdOf,
  toPosixPath,
  writeManifest,
  writePinned,
  type SnapshotFileEntry,
  type SnapshotManifest,
  type SnapshotSummary,
  type SnapshotTrigger,
} from './manifest.js'

/** 多智能体总览：快照时必须覆盖**所有**已注册 agent 的人格、技能与会话。 */
export interface SnapshotAgentState {
  readonly agentId: string
  readonly workspaceIds?: readonly string[]
  /** 人格状态（特质、年龄、演化轨迹），原样落到 persona/<agentId>.json。 */
  readonly persona?: Readonly<Record<string, unknown>>
  /** 活跃会话 id 列表，用于"开机后把会话也接回去"。 */
  readonly sessions?: readonly string[]
  /**
   * 技能绑定：落到 `state/skills.json`。
   *
   * 为什么单独一个文件而不是塞进 agents.json：
   *   - agents.json 是**指针**（谁存在、有哪些工作区/会话），给人和工具快速读；
   *   - skills.json 是**状态**（谁挂了什么、版本、开关、参数），体量随技能数增长，
   *     而且恢复时要整体替换。混在一起会让"读指针"这件事变贵，也让 diff 变脏。
   */
  readonly skills?: readonly SkillBinding[]
}

export interface SnapshotState {
  readonly agents: readonly SnapshotAgentState[]
  /**
   * 用户画像：落到 `state/user-profile.json`。
   *
   * 它是**按 workspace** 的，不属于任何一个 agent，所以不能塞进 agents[]。
   * 换机器恢复时若丢了它，Agent 人格还在、记忆还在，但它会忘了"对面是谁"——
   * 于是又开始从 README 署名里猜人名。这类"看起来只是称呼错了"的退化，
   * 比丢一条记忆更伤信任。
   */
  readonly userProfiles?: readonly UserProfile[]
  /**
   * 会话 → 人格 绑定：落到 `state/persona-identity.json`。
   *
   * 少了它，"人格漫游"只成功一半：设备 B 恢复了人物数据，但 B 上开的新会话
   * 没有任何绑定记录，于是又退回"新会话 = 新人格 = 空记忆"。
   */
  readonly personaIdentities?: readonly PersonaIdentity[]
  /** 额外需要纳入快照的仓库相对路径（如自建的 markdown 笔记）。 */
  readonly extraFiles?: readonly string[]
}

export interface SnapshotEngineOptions {
  /** 仓库根（绝对路径）。 */
  readonly root: string
  readonly deviceId: string
  readonly git: GitRunner
  /** 与 schema.ts 的 SCHEMA_VERSION 对齐，恢复时校验。 */
  readonly schemaVersion?: number
  /** 滑动窗口大小，默认 5（PRD 2）。 */
  readonly keep?: number
  readonly pinProtected?: boolean
  /** 单次快照体积上限，默认 256MB。 */
  readonly maxBytes?: number
  readonly authorName?: string
  readonly authorEmail?: string
  readonly clock?: () => number
  readonly onWarn?: (message: string) => void
  readonly sleep?: SleepFn
  /**
   * 日志实例（可选）：rollback 需要它追加「截断墓碑」（D-03）。不传时回退仍可用，
   * 只是冷启动重放可能把回退点之后跨天写出的 untracked 分片又读回来。
   */
  readonly journal?: Journal
  /** 采集当前多智能体状态；缺省只快照磁盘上已有文件。 */
  readonly collectState?: () => Promise<SnapshotState> | SnapshotState
}

export class SnapshotError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly detail?: unknown,
  ) {
    super(message)
    this.name = 'SnapshotError'
  }
}

export interface SnapshotResult {
  readonly manifest: SnapshotManifest
  readonly commit: string
  readonly tag: string
  readonly removed: readonly string[]
}

/** 这些目录/文件永远不进快照：库文件是派生数据，node_modules 是垃圾。 */
const EXCLUDED_DIRS = new Set([
  '.git',
  'node_modules',
  'snapshots',
  'lib',
  'dist',
  '.test-build',
])
const EXCLUDED_FILES = /^(memory\.db|memory\.db-wal|memory\.db-shm|.*\.log)$/

/**
 * 回退后派生库（memory.db）的延迟清理标记。
 *
 * Windows 上运行中的 SQLite 文件被进程锁住，rollback() 当场 rm 会抛 EBUSY，
 * 让接口 500 且派生库留在旧状态。改为先落这个标记，下次 boot **开库之前**
 * 清理三件套（db / wal / shm），随后由 journal 全量重放重建到回退点。
 * 标记还在时不允许再拍新快照，避免关机快照把内存里的旧库状态又写回工作区。
 */
export const DERIVED_RESET_MARKER = '.derived-reset-pending'

/** 读取标记是否存在（不存在 = false；其它 I/O 错误照常抛）。 */
export async function hasPendingDerivedReset(root: string): Promise<boolean> {
  try {
    await stat(join(root, DERIVED_RESET_MARKER))
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

/** 写入延迟清理标记；rollback 成功后调用。 */
export async function markPendingDerivedReset(root: string): Promise<void> {
  await mkdir(root, { recursive: true })
  await writeFile(join(root, DERIVED_RESET_MARKER), `${new Date().toISOString()}\n`, 'utf8')
}

/**
 * 启动早期（尚未打开 SQLite 时）消费标记：删除派生库三件套后再移除标记。
 * 返回 true 表示确实执行了一次回退清库；没有标记返回 false。
 */
export async function applyPendingDerivedReset(root: string): Promise<boolean> {
  if (!(await hasPendingDerivedReset(root))) return false
  for (const name of ['memory.db', 'memory.db-wal', 'memory.db-shm']) {
    await rm(join(root, name), { force: true })
  }
  await rm(join(root, DERIVED_RESET_MARKER), { force: true })
  return true
}

export class SnapshotEngine {
  readonly #root: string
  readonly #deviceId: string
  readonly #git: GitRunner
  readonly #schemaVersion: number
  #keep: number
  readonly #pinProtected: boolean
  readonly #maxBytes: number
  readonly #authorName: string
  readonly #authorEmail: string
  readonly #clock: () => number
  readonly #onWarn: (message: string) => void
  readonly #sleep: SleepFn
  readonly #journal: Journal | undefined
  readonly #collectState: (() => Promise<SnapshotState> | SnapshotState) | undefined

  constructor(options: SnapshotEngineOptions) {
    this.#root = options.root
    this.#deviceId = options.deviceId
    this.#git = options.git
    this.#schemaVersion = options.schemaVersion ?? SCHEMA_VERSION
    this.#keep = Math.max(1, options.keep ?? 5)
    this.#pinProtected = options.pinProtected ?? true
    this.#maxBytes = options.maxBytes ?? 268_435_456
    this.#authorName = options.authorName ?? 'dsh-shared-memories'
    this.#authorEmail = options.authorEmail ?? 'shared-memories@localhost'
    this.#clock = options.clock ?? Date.now
    this.#onWarn = options.onWarn ?? (() => {})
    this.#sleep = options.sleep ?? defaultSleep
    this.#journal = options.journal
    this.#collectState = options.collectState
  }

  get root(): string {
    return this.#root
  }

  /**
   * 采集：把状态落成文件并生成带 sha256 的清单。
   * 不碰 git，不产生历史——所以可以在定时器里高频调用而不脏历史。
   */
  async capture(trigger: SnapshotTrigger): Promise<SnapshotManifest> {
    if (await hasPendingDerivedReset(this.#root)) {
      throw new SnapshotError(
        'rollback-pending',
        '已回退到历史快照，派生库将在下次启动时清理并重建；重启生效前不再拍新快照',
      )
    }
    const at = this.#clock()
    const snapshotId = await this.#uniqueSnapshotId(at)
    const state = await this.#materializeState()
    const files = await this.#collectFiles(state)

    const totals = files.reduce(
      (acc, file) => ({ files: acc.files + 1, bytes: acc.bytes + file.bytes }),
      { files: 0, bytes: 0 },
    )
    if (totals.bytes > this.#maxBytes) {
      throw new SnapshotError(
        'snapshot-too-large',
        `快照体积 ${totals.bytes}B 超过上限 ${this.#maxBytes}B；请开启会话日志压缩或调大 snapshot.maxBytes`,
        totals,
      )
    }

    const journalSeq = await this.#collectJournalSeq()
    const manifest: SnapshotManifest = {
      version: 1,
      snapshotId,
      createdAt: at,
      device: this.#deviceId,
      trigger,
      schemaVersion: this.#schemaVersion,
      agentIds: state.agents.map((agent) => agent.agentId).sort(),
      workspaceIds: [
        ...new Set(state.agents.flatMap((agent) => agent.workspaceIds ?? [])),
      ].sort(),
      journalSeq,
      files,
      totals,
      summary: this.#summarize(trigger, state, totals.files, journalSeq),
    }
    await writeManifest(this.#root, manifest)
    return manifest
  }

  /** 提交：`git add -A` → 清单收敛 → commit → tag。失败一律抛结构化错误。 */
  async commit(
    manifest: SnapshotManifest,
  ): Promise<{ commit: string; tag: string; manifest: SnapshotManifest }> {
    await this.#ensureRepo()
    await this.#stageLocal()

    // 清单收敛：capture 扫的是工作区，`git add -A` 只收「未被忽略且仍存在」的文件。
    // 两者之间工作区还会动（journal 新建、文件被删、被 exclude 规则挡住），于是清单里
    // 可能留下一个提交里并不存在的条目——下次启动严格校验时它就是
    // snapshot-file-missing，整机降级只读（真机实测：QS-DT 首启后每次启动都卡在
    // 「快照提交里缺少文件：journal/devices/QS-DT/2026-11-22.jsonl」）。
    // 这里以索引为准回写清单，保证「清单里列的 = 提交里有的」。
    let effective = manifest
    const staged = await this.#git.run(['ls-files', '-z'])
    if (staged.code === 0) {
      const inIndex = new Set(staged.stdout.split('\u0000').filter((path) => path.length > 0))
      const dropped = manifest.files.filter((file) => !inIndex.has(file.path))
      if (dropped.length > 0) {
        this.#onWarn(
          `快照清单里 ${dropped.length} 个文件没进入提交（${dropped
            .slice(0, 3)
            .map((file) => file.path)
            .join('、')}${dropped.length > 3 ? ' 等' : ''}），已从清单剔除`,
        )
        const kept = manifest.files.filter((file) => inIndex.has(file.path))
        const totals = kept.reduce(
          (acc, file) => ({ files: acc.files + 1, bytes: acc.bytes + file.bytes }),
          { files: 0, bytes: 0 },
        )
        effective = { ...manifest, files: kept, totals }
        await writeManifest(this.#root, effective)
        await this.#stageLocal()
      }
    }

    const message = `snapshot(${manifest.trigger}): ${manifest.snapshotId} @${this.#deviceId}`
    const commit = await this.#git.run(['commit', '--allow-empty', '-m', message], {
      config: { 'user.name': this.#authorName, 'user.email': this.#authorEmail },
    })
    assertGitOk(commit, ['commit', '-m', message], 'git-commit-failed')

    const head = await this.#git.run(['rev-parse', 'HEAD'])
    assertGitOk(head, ['rev-parse', 'HEAD'], 'git-rev-parse-failed')
    let sha = head.stdout.trim()

    // V62-26（D-19）：manifest 要带 commit hash（追溯用），但 hash 只有 commit 之后
    // 才知道。先提交拿 sha → 回写 manifest.commit → amend 进同一提交，保证提交里的
    // manifest 就是最终版本（否则工作区留下脏 manifest，下次快照又混进去）。
    const finalManifest: SnapshotManifest = { ...effective, commit: sha, tag: `snap/${manifest.snapshotId}` }
    await writeManifest(this.#root, finalManifest)
    await this.#stageLocal()
    const amended = await this.#git.run(['commit', '--amend', '--no-edit'], {
      config: { 'user.name': this.#authorName, 'user.email': this.#authorEmail },
    })
    assertGitOk(amended, ['commit', '--amend'], 'git-commit-amend-failed')
    const amendedHead = await this.#git.run(['rev-parse', 'HEAD'])
    assertGitOk(amendedHead, ['rev-parse', 'HEAD'], 'git-rev-parse-failed')
    sha = amendedHead.stdout.trim()

    const tag = `snap/${manifest.snapshotId}`
    // annotated tag 同样需要 committer 身份：commit 传了 -c 而这里漏掉时，
    // 无全局 git 身份的环境会在 tag 这一步 exit 128「Committer identity unknown」，
    // 使 snapshot 在 commit 之后、rotate/push 之前抛错，整个漫游静默失效。
    const tagged = await this.#git.run(['tag', '-f', '-a', tag, '-m', message, sha], {
      config: { 'user.name': this.#authorName, 'user.email': this.#authorEmail },
    })
    assertGitOk(tagged, ['tag', tag], 'git-tag-failed')

    // commit hash 无法包含在它自己的树里（自引用），所以提交内的 manifest.json 只能存
    // amend 之前那次临时提交的 sha。对外返回的 manifest 统一带上最终 commit/tag 指向的 sha，
    // 让调用方看到的 `manifest.commit` 永远等于 `commit`。
    return { commit: sha, tag, manifest: { ...finalManifest, commit: sha } }
  }

  async #stageLocal(): Promise<void> {
    const add = await this.#git.run(['add', '-A'])
    assertGitOk(add, ['add', '-A'], 'git-add-failed')
  }

  /**
   * 滑窗清理：保留最近 `keep` 个（按 snapshotId 字典序 = 时间序），
   * Pin 过的一律跳过。删 tag 的同时删目录，并提交这次清理。
   */
  /**
   * 运行期改保留数量。设置页把 `snapshot.keep` 改小后要立刻生效——`#keep` 是构造时
   * 拷进来的快照，不回写它就得重启插件才生效（真机反馈："改了数字没反应"）。
   */
  applyKeep(keep: number): void {
    if (!Number.isFinite(keep)) return
    this.#keep = Math.max(1, Math.floor(keep))
  }

  async rotate(): Promise<{ removed: string[]; kept: string[] }> {
    // 只 prune 本机的快照：快照 id 以 `-<deviceId>` 结尾（v0.4.1 起），他机目录与
    // tag 属于他机的账本。若连他机的一起删，每次 snapshot 都会生成「删掉别的设备
    // 快照」的提交，两台设备互相剪除 → 必然分叉（终审 P1-④）。他机目录保留在本机
    // 工作区里还有第二个好处：restore 校验时不必再从远端拉他机文件，少一类不稳定。
    const all = (await this.#listSnapshotIds())
      .filter((id) => id.endsWith(`-${this.#deviceId}`))
      .sort()
    let pinned = new Set<string>()
    if (this.#pinProtected) {
      try {
        pinned = await readPinned(this.#root)
      } catch (error) {
        // fail-closed（终审 P2-15）：pinned.json 读不出时把本机所有快照都视为已 Pin，
        // 本轮一个都不清理。宁可少删占磁盘，不可把用户 Pin 过的快照误删。
        this.#onWarn(
          `Pin 清单读取失败，本轮不清理任何快照：${error instanceof Error ? error.message : String(error)}`,
        )
        pinned = new Set(all)
      }
    }
    const keep = new Set<string>(all.slice(Math.max(0, all.length - this.#keep)))
    for (const id of pinned) if (all.includes(id)) keep.add(id)

    const removed: string[] = []
    for (const id of all) {
      if (keep.has(id)) continue
      removed.push(id)
      const tag = `snap/${id}`
      const deleted = await this.#git.run(['tag', '-d', tag])
      // tag 不存在不算错：可能已经被别的设备删掉了。
      if (deleted.code !== 0 && !/not found/i.test(deleted.stderr)) {
        this.#onWarn(`删除 tag ${tag} 失败：${deleted.stderr.trim()}`)
      }
      // 目录删除失败不致命：Windows 上目录可能被别的进程短暂占用（EPERM），
      // 抛错会让整条快照失败、上层疯狂重试。降级为 warn，留到下次 rotate 再清。
      try {
        await rm(join(this.#root, 'snapshots', id), { recursive: true, force: true })
      } catch (error) {
        this.#onWarn(
          `删除快照目录 ${id} 失败（下次 rotate 重试）：${error instanceof Error ? error.message : String(error)}`,
        )
      }
    }

    if (removed.length > 0) {
      await this.#stageLocal()
      const commit = await this.#git.run(
        ['commit', '--allow-empty', '-m', `chore(snapshot): prune ${removed.length} old snapshot(s)`],
        { config: { 'user.name': this.#authorName, 'user.email': this.#authorEmail } },
      )
      if (commit.code !== 0) this.#onWarn(`清理提交失败：${commit.stderr.trim()}`)
    }

    return { removed, kept: [...keep].sort() }
  }

  async snapshot(trigger: SnapshotTrigger): Promise<SnapshotResult> {
    const manifest = await this.capture(trigger)
    // commit() 里已经把带 commit hash 的 manifest amend 进同一提交，
    // 它返回的 manifest 就是最终版本（提交里的那份），这里无需再写工作区。
    const { commit, tag, manifest: finalManifest } = await this.commit(manifest)
    const { removed } = await this.rotate()
    return { manifest: finalManifest, commit, tag, removed }
  }

  /** UI 时间轴数据源：按时间倒序。 */
  async history(): Promise<SnapshotSummary[]> {
    // 列表只读不删，Pin 清单读失败就按「无 Pin」展示并告警，不把列表接口打崩。
    let pinned = new Set<string>()
    try {
      pinned = await readPinned(this.#root)
    } catch (error) {
      this.#onWarn(`Pin 清单读取失败（时间轴按未 Pin 展示）：${error instanceof Error ? error.message : String(error)}`)
    }
    const ids = await this.#listSnapshotIds()
    const out: SnapshotSummary[] = []
    for (const id of ids) {
      try {
        const manifest = await readManifest(this.#root, id)
        out.push({
          snapshotId: manifest.snapshotId,
          createdAt: manifest.createdAt,
          device: manifest.device,
          trigger: manifest.trigger,
          summary: manifest.summary,
          files: manifest.totals.files,
          bytes: manifest.totals.bytes,
          pinned: pinned.has(manifest.snapshotId),
          // 清单是 amend 之前写入的，里面的 commit 只是临时 sha；以标签实际指向的提交为准，
          // 否则时间轴/接口展示的 commit 与 git 里可 checkout 的真实提交永远对不上。
          commit: await this.#actualCommitOf(manifest.snapshotId, manifest.commit ?? ''),
        })
      } catch (error) {
        this.#onWarn(`快照清单不可读（${id}）：${error instanceof Error ? error.message : String(error)}`)
      }
    }
    return out.sort((a, b) => b.createdAt - a.createdAt)
  }

  /** 解析快照标签实际指向的 commit；标签缺失或损坏时退回清单里的记录值。 */
  async #actualCommitOf(snapshotId: string, fallback: string): Promise<string> {
    const ref = await this.#git.run(['rev-parse', '--verify', '--quiet', `refs/tags/snap/${snapshotId}^{commit}`])
    const actual = ref.stdout.trim()
    return ref.code === 0 && actual.length > 0 ? actual : fallback
  }

  /** Pin / 取消 Pin。 */
  async setPinned(snapshotId: string, pinned: boolean): Promise<void> {
    // 先验存在性：Pin 一个不存在的 id 会写进 pinned.json 并永久占一个"保留位"，
    // 用户以为"钉住了某个版本"，实际钉住的是空气——这类静默比报错坏得多。
    await this.#assertSnapshotExists(snapshotId)
    // 读失败直接抛：带着一个读不出的旧清单去写会覆盖用户已有的 Pin 列表（fail-closed）。
    const current = await readPinned(this.#root)
    if (pinned) current.add(snapshotId)
    else current.delete(snapshotId)
    await writePinned(this.#root, current)
  }

  /** 一键回退：把工作树硬切到某个快照，并生成一个新 commit（保留"回退过"这件事）。 */
  async rollback(snapshotId: string): Promise<{ commit: string }> {
    await this.#assertSnapshotExists(snapshotId)
    const tag = `snap/${snapshotId}`
    const checkout = await this.#git.run(['checkout', tag, '--', '.'])
    assertGitOk(checkout, ['checkout', tag], 'git-checkout-failed')

    // D-03：回退点之后跨天写出的 journal 分片是 untracked 文件，上面的 checkout 不会删它，
    // #stageLocal 的 `git add -A` 反而会把它收进 revert 提交——冷启动 readMerged 全量重读
    // 所有分片，回退点之后的记忆又「复活」。这里追加一条截断墓碑，标记本机在回退点的
    // seq 高水位，readMerged 重放时据此丢弃本机 seq 更大的记录。
    await this.#appendTruncateTombstone(snapshotId)

    // checkout 会把「目标快照里不存在」的外设备账本从工作区抹掉，若直接 add -A，
    // revert 提交会顺手删除他机文件（P1-④ 同源）。用 #stageLocal：本机回退本机的，
    // 外设备索引条目恢复原状。
    await this.#stageLocal()
    const commit = await this.#git.run(
      ['commit', '--allow-empty', '-m', `revert: rollback to ${snapshotId}`],
      { config: { 'user.name': this.#authorName, 'user.email': this.#authorEmail } },
    )
    assertGitOk(commit, ['commit', '-m', 'rollback'], 'git-commit-failed')
    // memory.db 是 gitignore 的派生数据，`git checkout tag -- .` 不会回退它。若保留旧库，
    // 下次冷启动从旧库继续用，tag 之后新增的记忆不会被清掉（回退假成功）。
    // 但运行中的 SQLite 在 Windows 上被锁住，不能当场 unlink（实测 EBUSY）；改落延迟标记，
    // 由下次 boot 开库前 applyPendingDerivedReset() 清掉三件套并全量重放。
    await markPendingDerivedReset(this.#root)
    const head = await this.#git.run(['rev-parse', 'HEAD'])
    assertGitOk(head, ['rev-parse', 'HEAD'], 'git-rev-parse-failed')

    return { commit: head.stdout.trim() }
  }

  /**
   * D-03：回退时追加截断墓碑。标记「本机在回退点的 seq 高水位」，冷启动 readMerged
   * 据此丢弃本机 seq 更大的记录，堵住「回退点之后跨天写出的 untracked 分片被 add -A
   * 收进 revert 提交 → 全量重放复活」的洞。读不到 manifest 不阻断回退（墓碑写不出最多
   * 是回退假成功，比回退直接失败轻得多），只告警。
   */
  async #appendTruncateTombstone(snapshotId: string): Promise<void> {
    if (!this.#journal) return
    let floor = 0
    let createdAt = this.#clock()
    try {
      const manifest = await readManifest(this.#root, snapshotId)
      floor = manifest.journalSeq?.[this.#deviceId] ?? 0
      createdAt = manifest.createdAt ?? createdAt
    } catch (error) {
      this.#onWarn(
        `回退截断墓碑读取快照水位失败（${error instanceof Error ? error.message : String(error)}）：` +
          '回退仍继续，但回退点之后跨天写出的记忆可能在下次冷启动复活。',
      )
      return
    }
    await this.#journal.append({
      op: 'journal.truncate',
      truncateSeq: floor,
      truncateAt: createdAt,
      snapshotId,
    })
  }

  // ── 内部 ────────────────────────────────────────────────────────────────

  /** 快照 tag 是否存在。Pin / Rollback 共用同一把尺子。 */
  async #assertSnapshotExists(snapshotId: string): Promise<void> {
    const ref = await this.#git.run(['rev-parse', '--verify', '--quiet', `refs/tags/snap/${snapshotId}`])
    if (ref.code !== 0) {
      throw new SnapshotError('snapshot-not-found', `找不到快照 ${snapshotId}`, { snapshotId })
    }
  }

  /** 仓库为空时 `git init`（纯本地模式也这么用）。 */
  async #ensureRepo(): Promise<void> {
    const probe = await this.#git.run(['rev-parse', '--git-dir'])
    if (probe.code !== 0) {
      const init = await this.#git.run(['init', '-b', 'main'])
      if (init.code !== 0) {
        throw new SnapshotError('git-init-failed', `git init 失败：${init.stderr.trim()}`)
      }
      // 首次初始化也要先把 .gitignore 落盘再 add，否则 memory.db 会被 add -A 收进首个 commit。
      await this.#ensureGitignore()
      await this.#git.run(['add', '-A'])
      await this.#git.run(['commit', '--allow-empty', '-m', 'chore: init shared-memories repo'], {
        config: { 'user.name': this.#authorName, 'user.email': this.#authorEmail },
      })
    } else {
      // 已存在的仓库也可能是陌生仓库（repo.path 指向了别人的项目目录），
      // 先验证归属，再补 .gitignore（v0.3.5 之前从未写过它）。
      await this.#assertNotNested()
      await this.#ensureGitignore()
    }
    // 新旧仓库都钉死行尾策略：清单里记的是工作区字节的 sha256。
    // 一旦 git 把 LF 转成 CRLF（Windows 默认 core.autocrlf=true），恢复时的校验
    // 就会把"一次完全正常的拉取"判成 snapshot-corrupt——假篡改比真篡改更难查。
    await this.#pinLineEndings()
  }

  /**
   * 防御「repo.path 是别的 Git 仓库的子目录」：`git rev-parse --git-dir` 会返回
   * 父目录的 .git，probe 成功走 else 分支，随后的 `git add -A` 会把父目录项目文件
   * （含 .env 等敏感文件）一并提交推送（评价四 P0-3 实测复现）。
   *
   * 尺子是 work-tree 顶层：dsm 数据根的 show-toplevel 必须等于数据根本身。
   * Windows 路径大小写不敏感，用 toLowerCase 比较。
   */
  async #assertNotNested(): Promise<void> {
    const toplevel = await this.#git.run(['rev-parse', '--show-toplevel'])
    if (toplevel.code !== 0) return // 无 work tree（如裸仓库），交给后续步骤处理。
    const top = resolve(toplevel.stdout.trim()).toLowerCase()
    const root = resolve(this.#root).toLowerCase()
    if (top !== root) {
      throw new SnapshotError(
        'repo-hijack',
        `repo.path 嵌套在另一个 Git 仓库内（仓库根「${toplevel.stdout.trim()}」≠ 数据根「${this.#root}」），在此 git add -A 会把外层项目文件一并提交推送，拒绝快照`,
        { toplevel: top, root },
      )
    }
  }

  /**
   * 确保数据根有 .gitignore，且 memory.db 不在索引里。
   *
   * memory.db / -wal / -shm 是从 journal 逐条重放出来的派生数据，真相源是
   * journal/*.jsonl。`git add -A` 若不排除它们，会把几 MB 的库文件连同 -wal 一起
   * 提交推送（v0.3.5 及之前就这样），与 schema.ts「库文件永远不进 git」的承诺矛盾。
   * 已跟踪的旧文件用 `git rm --cached --ignore-unmatch` 从索引摘掉（磁盘文件保留），
   * 该命令幂等：文件不在索引时 ignore-unmatch 让它返回成功。
   */
  async #ensureGitignore(): Promise<void> {
    const gi = join(this.#root, '.gitignore')
    const content = [
      '# 派生数据：真相源是 journal/*.jsonl，库文件是重放产物，永不进 git。',
      'memory.db',
      'memory.db-wal',
      'memory.db-shm',
      'memory.db-journal',
      '',
    ].join('\n')
    await writeFile(gi, content, 'utf8')
    await this.#git.run([
      'rm',
      '--cached',
      '--ignore-unmatch',
      '--',
      'memory.db',
      'memory.db-wal',
      'memory.db-shm',
      'memory.db-journal',
    ])
  }

  /** 关掉文本行尾转换，让"存进去的字节"和"校验的字节"是同一份。 */
  async #pinLineEndings(): Promise<void> {
    for (const [key, value] of [
      ['core.autocrlf', 'false'],
      ['core.eol', 'lf'],
    ] as const) {
      const result = await this.#git.run(['config', key, value])
      if (result.code !== 0) this.#onWarn(`设置 ${key}=${value} 失败：${result.stderr.trim()}`)
    }
  }

  /** 把多智能体状态写成磁盘文件，使其进入 sha256 清单。 */
  async #materializeState(): Promise<SnapshotState> {
    if (!this.#collectState) return { agents: [] }
    const state = await this.#collectState()

    const personaDir = join(this.#root, 'persona')
    // state 按设备分目录（v0.6.0 起）：每台设备只写自己的目录，rebase 时各设备的
    // 改动落在不同文件里自动合并，不再「同一 state/*.json 双改 → add/add 冲突 →
    // 必然分叉」（终审 P1-④）。老格式 state/<name>.json 由读取端继续兼容。
    const stateDir = join(this.#root, 'state', this.#deviceId)
    await mkdir(personaDir, { recursive: true })
    // 本机目录整清重写：上次快照之后已销毁的 agent/画像不能以旧文件形式残留，
    // 否则「对齐语义」会把已删的状态又带回来。只清本机目录，他机目录一概不碰。
    await rm(stateDir, { recursive: true, force: true })
    await mkdir(stateDir, { recursive: true })
    for (const agent of state.agents) {
      if (!agent.persona) continue
      await writeFile(
        join(personaDir, `${sanitizeName(agent.agentId)}.json`),
        `${JSON.stringify(agent.persona, null, 2)}\n`,
        'utf8',
      )
    }
    await writeFile(
      join(stateDir, 'agents.json'),
      `${JSON.stringify(
        {
          version: 2,
          // 注意：不写 device / capturedAt 字段——状态文件必须逐字节确定（同一逻辑状态
          // 产出相同文件）。deviceId 已由目录名 state/<deviceId>/ 与快照 id 后缀承载；
          // 快照时间由 snapshotId 承载。
          agents: state.agents.map((agent) => ({
            agentId: agent.agentId,
            workspaceIds: agent.workspaceIds ?? [],
            sessions: agent.sessions ?? [],
            hasPersona: Boolean(agent.persona),
            // 只放数量与 id：完整绑定（版本/开关/参数）在 state/skills.json。
            skillCount: agent.skills?.length ?? 0,
            enabledSkillIds: (agent.skills ?? [])
              .filter((skill) => skill.enabled)
              .map((skill) => skill.skillId),
          })),
        },
        null,
        2,
      )}\n`,
      'utf8',
    )
    await this.#writeSkillState(stateDir, state)
    await this.#writeUserProfileState(stateDir, state)
    await this.#writeIdentityState(stateDir, state)
    return state
  }

  /**
   * 会话 → 人格 绑定落盘。
   *
   * 和画像、技能同一个理由：恢复端要能区分"这版快照不记绑定"与"绑定是空的"。
   * 没这个文件时恢复端一条都不动（老快照不许把本机的继承关系清空）。
   */
  async #writeIdentityState(stateDir: string, state: SnapshotState): Promise<void> {
    const identities = [...(state.personaIdentities ?? [])]
      .sort((a, b) => (a.workspaceId === b.workspaceId ? a.boundAt - b.boundAt : a.workspaceId.localeCompare(b.workspaceId)))
      .map((identity) => ({
        agentId: identity.agentId,
        workspaceId: identity.workspaceId,
        personaId: identity.personaId,
        boundAt: identity.boundAt,
        lastSeenAt: identity.lastSeenAt,
      }))
    await writeFile(
      join(stateDir, 'persona-identity.json'),
      `${JSON.stringify(
        {
          version: 1,
          // 不写 capturedAt：墙钟每设备不同，会让两台设备同一逻辑状态产出不同字节，
          // 制造假 add/add 冲突（P0-1/P1-B）。快照时间由 snapshotId 承载。
          identities,
        },
        null,
        2,
      )}\n`,
      'utf8',
    )
  }

  /**
   * 用户画像落盘。一个工作区一条，**空画像也写**。
   *
   * 和技能同一个理由：恢复端必须能区分"这个工作区真的有画像但内容为空"与
   * "这版快照根本不记画像"。前者应当覆盖、后者必须原样保留本机现状。
   */
  async #writeUserProfileState(stateDir: string, state: SnapshotState): Promise<void> {
    const profiles = [...(state.userProfiles ?? [])]
      .sort((a, b) => a.workspaceId.localeCompare(b.workspaceId))
      .map((profile) => ({
        workspaceId: profile.workspaceId,
        displayName: profile.displayName,
        preferredAddress: profile.preferredAddress,
        notes: profile.notes,
        updatedAt: profile.updatedAt,
        updatedBy: profile.updatedBy,
      }))
    await writeFile(
      join(stateDir, 'user-profile.json'),
      `${JSON.stringify(
        {
          version: 1,
          profiles,
        },
        null,
        2,
      )}\n`,
      'utf8',
    )
  }

  /**
   * 技能绑定落盘。
   *
   * 三件必须做对的事：
   *   1. 即使某个 Agent 一个技能都没有，也要写一条空记录 —— 否则恢复端无法区分
   *      "这人没有技能"和"这个版本的快照不记技能"，前者要清空、后者要保留本机现状。
   *   2. 按 id 排序（`normalizeBindings` 已保证）：顺序抖动会让每次快照都产生 diff。
   *   3. 带上 `workspaceIds`：绑定是 (workspace, agent) 二元组，不能丢维度。
   */
  async #writeSkillState(stateDir: string, state: SnapshotState): Promise<void> {
    const agents = state.agents.map((agent) => ({
      agentId: agent.agentId,
      workspaceIds: agent.workspaceIds ?? [],
      skills: normalizeBindings(agent.skills ?? []).map((skill) => ({
        skillId: skill.skillId,
        version: skill.version ?? '',
        enabled: skill.enabled,
        config: skill.config ?? {},
        grantedBy: skill.grantedBy ?? 'user',
      })),
    }))
    await writeFile(
      join(stateDir, 'skills.json'),
      `${JSON.stringify({ version: 1, agents }, null, 2)}\n`,
      'utf8',
    )
  }

  /** 递归收集状态文件（排除派生数据与快照自身）。 */
  async #collectFiles(state: SnapshotState): Promise<SnapshotFileEntry[]> {
    const out: SnapshotFileEntry[] = []
    let root: string
    try {
      root = this.#root
      await stat(root)
    } catch {
      return out
    }

    const walk = async (dir: string, rel: string): Promise<void> => {
      // 显式标注 Dirent[]：`Awaited<ReturnType<typeof readdir>>` 会命中重载里的
      // Buffer 版本，于是 entry.name 变成 Buffer，后面所有 string 操作全废。
      let entries: Dirent[]
      try {
        entries = await readdir(dir, { withFileTypes: true })
      } catch {
        return
      }
      for (const entry of entries) {
        const absolute = join(dir, entry.name)
        const childRel = rel === '' ? entry.name : `${rel}/${entry.name}`
        if (entry.isDirectory()) {
          if (EXCLUDED_DIRS.has(entry.name)) continue
          // 簿记按设备分片（终审 P1-④ 的第二半）：本机清单只列本机快照与日志。
          // 他机 snapshots/ 与 journal/devices/ 目录不进清单——他机文件的完整性由
          // 他机自己的快照负责校验，本机不再替它们背书，也不会因为磁盘上缺了他机
          // 文件而把自己判 degraded。journal/devices/purge 是全局墓碑账本，照常收。
          if (rel === 'snapshots' && !entry.name.endsWith(`-${this.#deviceId}`)) continue
          if (rel === 'journal/devices' && entry.name !== this.#deviceId && entry.name !== 'purge') {
            continue
          }
          await walk(absolute, childRel)
          continue
        }
        if (!entry.isFile()) continue
        if (EXCLUDED_FILES.test(entry.name)) continue
        if (entry.name.endsWith('.db') || entry.name.endsWith('.db-wal')) continue
        const { sha256, bytes } = await hashFile(absolute)
        const path = toPosixPath(root, absolute)
        out.push({ path, sha256, bytes, kind: kindOf(path) })
      }
    }

    await walk(root, '')
    // 显式声明的额外文件：不在仓库根下也要纳入（内容一致才会计入）。
    for (const extra of state.extraFiles ?? []) {
      const absolute = join(root, extra)
      try {
        const { sha256, bytes } = await hashFile(absolute)
        out.push({ path: toPosixPath(root, absolute), sha256, bytes, kind: 'meta' })
      } catch {
        this.#onWarn(`额外文件不存在，已跳过：${extra}`)
      }
    }
    return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  }

  /** 每个设备 journal 的最大 seq，恢复后做增量回放用。 */
  async #collectJournalSeq(): Promise<Record<string, number>> {
    const dir = join(this.#root, 'journal', 'devices')
    const out: Record<string, number> = {}
    let devices: string[]
    try {
      devices = (await readdir(dir, { withFileTypes: true }))
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
    } catch {
      return out
    }
    for (const device of devices) {
      // purge 设备装的是墓碑（agent.purge），不是真实设备的 seq 水位。墓碑必须
      // 无条件重放，绝不能进 checkpoint 水位——否则未来一旦恢复增量回放
      // （seq > sinceSeq[device]），墓碑会因为 seq<=水位 被跳过，被销毁的 agent 复活。
      if (device === 'purge') continue
      const files = (await readdir(join(dir, device))).filter((name) => name.endsWith('.jsonl')).sort()
      let max = 0
      for (const file of files) {
        const content = await readFile(join(dir, device, file), 'utf8')
        for (const line of content.split('\n')) {
          if (!line.trim()) continue
          try {
            const record = JSON.parse(line) as { seq?: number }
            if (typeof record.seq === 'number' && record.seq > max) max = record.seq
          } catch {
            // 坏行跳过：恢复流程自己会再报一次。
          }
        }
      }
      out[device] = max
    }
    return out
  }

  /**
   * 生成不与已有快照重名的 id。
   *
   * `snapshotIdOf` 只精确到秒。同一秒内采集两次（固定时钟的测试、idle 与 shutdown
   * 撞在同一秒、两台设备同一秒各拍一次）会得到同一个 id → 同一个 `snap/<id>` tag
   * 被 `git tag -f` 改写 → `git push --tags` 因「远端已有该 tag 且指向别的提交」被
   * 拒：分支其实推上去了，但 push 返回非零，触发退避重试；真机 CI 上再叠加
   * unref 的 sleep，整条测试被判"挂起"直接取消。
   *
   * 跨设备去重：`#listSnapshotIds()` 只看本地 `snapshots/` 目录，看不到另一台设备在
   * 同一秒已经占用的 id。把 deviceId 掺进 id 后，两台设备同秒各拍一次会得到不同 tag，
   * 从根上避免「push --tags 撞名被远端拒」（评价 1/2 实测的跨设备同秒冲突）。
   * 同一台设备同秒仍靠 `-2`/`-3` 递增兜底，字典序仍与时间序一致。
   */
  async #uniqueSnapshotId(at: number): Promise<string> {
    const base = snapshotIdOf(at)
    // 与快照文件命名保持一致：deviceId 里不能有会破坏 tag / 目录路径的字符。
    const device = sanitizeName(this.#deviceId) || 'local'
    const rooted = `${base}-${device}`
    const taken = new Set(await this.#listSnapshotIds())
    if (!taken.has(rooted)) return rooted
    for (let n = 2; n < 1000; n++) {
      const candidate = `${rooted}-${n}`
      if (!taken.has(candidate)) return candidate
    }
    throw new SnapshotError('snapshot-id-exhausted', `同一秒内快照过多，无法为 ${rooted} 分配唯一 id`)
  }

  async #listSnapshotIds(): Promise<string[]> {
    try {
      const entries = await readdir(join(this.#root, 'snapshots'), { withFileTypes: true })
      return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name)
    } catch {
      return []
    }
  }

  #summarize(
    trigger: SnapshotTrigger,
    state: SnapshotState,
    files: number,
    journalSeq: Readonly<Record<string, number>>,
  ): string {
    const devices = Object.keys(journalSeq).length
    const agents = state.agents.length
    const reasons: Record<SnapshotTrigger, string> = {
      interval: '定时',
      idle: '空闲',
      shutdown: '关机',
      manual: '手动',
      'pre-rollback': '回退前保护',
    }
    return `${reasons[trigger]}快照 · ${agents} 个智能体 · ${files} 个文件 · ${devices} 台设备日志`
  }
}

function kindOf(path: string): SnapshotFileEntry['kind'] {
  if (path.startsWith('journal/')) return 'journal'
  if (path.startsWith('persona/')) return 'persona'
  if (path.startsWith('rules/')) return 'rules'
  if (path.startsWith('state/')) return 'state'
  return 'meta'
}

/** agentId 可能包含路径分隔符（理论上不该有），落文件名前先消毒。 */
function sanitizeName(value: string): string {
  return value.replace(/[^0-9A-Za-z._-]/g, '_').slice(0, 120) || 'anonymous'
}
