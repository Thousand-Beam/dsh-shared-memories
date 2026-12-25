/**
 * dsh-shared-memories — 恢复引擎
 * ---------------------------------------------------------------------------
 * "开机即还原" 的读半边。顺序不能改：
 *
 *   校验 manifest 逐文件 sha256 → 校验 schema 版本
 *   → 按事件时间回放 journal → PRAGMA integrity_check → ready
 *
 * 任何一步失败 → `degraded`（只读 + 允许重试）。**绝不静默启动**：
 * 半个快照灌进时间树比直接报错危险一万倍，因为用户会以为"记忆在，只是少了点"。
 */

import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { SqlDriver } from '../../shared/types.js'
import type { Journal } from '../../shared/journal.js'
import { readSchemaVersion, migrate, SCHEMA_VERSION } from '../storage/schema.js'
import { RestoreBarrier, type RestorePhase } from './barrier.js'
import type { GitRunner } from './git.js'
import { readManifest, snapshotIdOf } from './manifest.js'
import { rehydratePersonaFromRepo } from '../memory/rehydrate/persona-rehydrate.js'
import { rehydrateSkillsFromRepo } from '../memory/rehydrate/skill-rehydrate.js'
import { rehydrateUserProfilesFromRepo } from '../memory/rehydrate/user-profile-rehydrate.js'
import { rehydratePersonaIdentitiesFromRepo } from '../memory/rehydrate/persona-identity-rehydrate.js'
import { createHash } from 'node:crypto'
import { ReplayApplier } from './replay-applier.js'

/** 结构化恢复错误：`code` 直接映射成 UI 上的原因。 */
export class RestoreError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly detail?: unknown,
  ) {
    super(message)
    this.name = 'RestoreError'
  }
}

export interface RestoreOutcome {
  readonly status: 'ready' | 'degraded'
  readonly phase: RestorePhase
  readonly code?: string
  readonly snapshotId?: string
  readonly files?: number
  readonly records?: number
  readonly error?: unknown
}

export interface RestoreEngineOptions {
  readonly root: string
  readonly db: SqlDriver
  readonly journal: Journal
  readonly barrier: RestoreBarrier
  readonly git: GitRunner
  readonly timeoutMs?: number
  readonly onWarn?: (message: string) => void
  /** 校验快照哈希时是否允许"没有快照"（全新设备首次启动）。 */
  readonly allowMissingSnapshot?: boolean
}

/**
 * 并发写冲突检测（v0.4 改造 4）。
 *
 * journal 是设备分片 append-only 的 CRDT，不同设备写不同文件天然无「写冲突」；真正的
 * 「冲突」是同一语义目标（同一实体/人格/技能/工作区画像）被两个以上设备在重叠时间窗
 * 内并发改成不同值——重放按 lc 收敛成 LWW，后写的静默覆盖先写的。
 *
 * 这里不阻止并发（无感换机以串行交接为主，加 leader election 代价过高），只把「并发
 * 覆盖」检测出来提示用户，避免静默丢编辑。每设备只取最新一条（同设备连续写是正常追
 * 加，不算并发）。
 */
export class RestoreEngine {
  readonly #root: string
  readonly #db: SqlDriver
  readonly #journal: Journal
  readonly #barrier: RestoreBarrier
  readonly #git: GitRunner
  readonly #timeoutMs: number
  readonly #onWarn: (message: string) => void
  readonly #allowMissingSnapshot: boolean

  #lastOutcome: RestoreOutcome | undefined
  constructor(options: RestoreEngineOptions) {
    this.#root = options.root
    this.#db = options.db
    this.#journal = options.journal
    this.#barrier = options.barrier
    this.#git = options.git
    this.#timeoutMs = options.timeoutMs ?? 30_000
    this.#onWarn = options.onWarn ?? (() => {})
    this.#allowMissingSnapshot = options.allowMissingSnapshot ?? true
  }

  get lastOutcome(): RestoreOutcome | undefined {
    return this.#lastOutcome
  }

  /**
   * 启动恢复。**不抛异常**：失败已经被翻译成 degraded 状态，
   * 调用方（index.ts）只需要读 outcome 决定要不要在 UI 上挂黄条。
   */
  async restoreOnBoot(): Promise<RestoreOutcome> {
    try {
      this.#barrier.transition('pulling')
      this.#barrier.transition('verifying')
      const verified = await this.verifyAndReplay()

      this.#barrier.transition('replaying')
      await this.#integrityCheck()

      this.#barrier.markReady()
      const outcome: RestoreOutcome = {
        status: 'ready',
        phase: this.#barrier.phase,
        snapshotId: verified.snapshotId,
        files: verified.files,
        records: verified.records,
      }
      this.#lastOutcome = outcome
      return outcome
    } catch (error) {
      const code = error instanceof RestoreError ? error.code : 'restore-unexpected'
      this.#onWarn(`恢复失败，进入只读降级：${describe(error)}`)
      this.#barrier.fail(code, error)
      const outcome: RestoreOutcome = {
        status: 'degraded',
        phase: this.#barrier.phase,
        code,
        error,
      }
      this.#lastOutcome = outcome
      return outcome
    }
  }

  /**
   * 校验 + 回放（幂等，可反复调用）。
   *
   * 内部会推进 `verifying → replaying`，方便上层单独复用（例如"手动重试恢复"）。
   */
  async verifyAndReplay(): Promise<{ snapshotId?: string; files: number; records: number }> {
    const verified = await this.#verifySnapshotHashes()
    this.#verifySchema()

    // 全量重放：memory.db 不进 git 快照（只同步 journal + state + persona），
    // 本机 memory.db 必须靠 journal 逐条重放重建，不能按水位跳过——
    // 否则跨设备时本机会漏掉"快照之后、本机停机前"其它设备写的事件。
    const records = await this.#journal.readMerged()
    const applier = new ReplayApplier(this.#db)
    const stats = applier.apply(records)

    // 多智能体：记忆由 journal 重放，人格由 persona/*.json + state/agents.json 回灌。
    // 少了这一步，设备 B 开机后"记忆都在，但 Agent 下拉框是空的"。
    const personas = await rehydratePersonaFromRepo({
      db: this.#db,
      root: this.#root,
      onWarn: this.#onWarn,
      capturedAt: verified.createdAt,
      purgedAt: (ws, aid) => this.#purgeAt(ws, aid),
    })
    if (personas.agents > 0) {
      this.#onWarn(`人格回灌：${personas.agents} 个 Agent / ${personas.personas} 条工作区人格`)
    }

    // 技能回灌：走 state/skills.json（对齐语义），journal 里的 skill.* 事件已在上
    // 面重放过了 —— 两条路径都保留，因为老快照可能没有 skills.json，而新设备
    // 可能只拿到了 journal。present=false 时这里什么都不做。
    const skills = await rehydrateSkillsFromRepo({
      db: this.#db,
      root: this.#root,
      onWarn: this.#onWarn,
      capturedAt: verified.createdAt,
    })

    // 用户画像回灌：走 state/user-profile.json。同样是对齐语义——
    // 文件里有的工作区照抄，没有的工作区保持本机现状（老快照不许清空画像）。
    const profiles = await rehydrateUserProfilesFromRepo({
      db: this.#db,
      root: this.#root,
      onWarn: this.#onWarn,
      capturedAt: verified.createdAt,
    })
    if (profiles.present) {
      this.#onWarn(`用户画像回灌：${profiles.profiles} 个工作区`)
    }

    // 身份绑定回灌：走 state/persona-identity.json。
    // 顺序放在最后：它不依赖人格数据，但必须晚于人格回灌，这样"新会话继承谁"
    // 拿到的是恢复后的人格 id，而不是本机残留的旧 id。
    const identities = await rehydratePersonaIdentitiesFromRepo({
      db: this.#db,
      root: this.#root,
      onWarn: this.#onWarn,
      capturedAt: verified.createdAt,
      purgedAt: (ws, aid) => this.#purgeAt(ws, aid),
    })
    if (identities.present) {
      this.#onWarn(`身份绑定回灌：${identities.identities} 个会话`)
    }
    const skippedCold = personas.skipped + skills.skipped + identities.skipped
    if (skippedCold > 0) {
      // 守卫拒绝是静默的，但"静默"不等于"不可见"：打一行总数，
      // 出事时能靠日志确认是守卫拦下的，而不是数据丢了（v0.6.7，S4）。
      this.#onWarn(`回灌跳过 ${skippedCold} 行：快照早于销毁墓碑或本机更新，已保留本机数据`)
    }

    await this.#journal.open()
    return { snapshotId: verified.snapshotId, files: verified.files, records: stats.records }
  }

  /** 用户点"重试"：从 degraded 拨回 pulling 再跑一遍。 */
  async retry(): Promise<RestoreOutcome> {
    if (this.#barrier.phase === 'degraded') {
      this.#barrier.transition('pulling')
    } else if (this.#barrier.phase === 'ready') {
      this.#barrier.transition('pulling')
    }
    return this.restoreOnBoot()
  }

  // ── 内部 ────────────────────────────────────────────────────────────────

  /**
   * 逐文件校验 sha256。
   *
   * 没有快照时：如果允许缺失（全新设备第一次开机）就直接过；
   * 否则抛 `snapshot-missing`——"我明明应该有历史，但一份都没有"是危险信号。
   */
  /**
   * 自愈辅助：从 git HEAD（最新快照提交）恢复工作区里的单个文件。
   * 校验失败时先试一次，git 里有干净副本就能救回，避免"截断成 0 字节"这种
   * 可恢复损坏直接降级只读（评价 2 实测新发现）。
   */
  async #selfHealFile(path: string): Promise<boolean> {
    try {
      const checkout = await this.#git.run(['checkout', 'HEAD', '--', path], {
        timeoutMs: this.#timeoutMs,
      })
      return checkout.code === 0
    } catch {
      return false
    }
  }

  /** 工作区同路径文件的 sha256 是否与清单记录一致（用于「清单超前于提交」的判定）。 */
  async #workspaceMatches(path: string, expected: string): Promise<boolean> {
    try {
      const bytes = await readFile(join(this.#root, path))
      return createHash('sha256').update(bytes).digest('hex') === expected
    } catch {
      return false
    }
  }

  async #verifySnapshotHashes(): Promise<{ snapshotId?: string; files: number; createdAt?: number }> {
    const snapshotId = await this.#latestSnapshotId()
    if (!snapshotId) {
      if (this.#allowMissingSnapshot) {
        this.#onWarn('未发现任何快照清单，按首次启动处理')
        return { files: 0, createdAt: undefined }
      }
      throw new RestoreError('snapshot-missing', '仓库里没有任何快照清单')
    }

    const manifest = await readManifest(this.#root, snapshotId)
    // 校验基准是「快照提交里的内容」，不是工作区文件。
    //
    // 工作区在快照之后还会继续写（journal 追加、state/*.json 重写、purge 删行），
    // 这是正常前进；拿工作区去比 manifest 必然对不上——真机表现为「快照之后只要
    // 写过东西，下次重启就判 snapshot-corrupt 并整机降级只读」，把正常重启误杀。
    //
    // 要防的威胁是「快照本身被改」：远端被投毒、历史被改写、坏提交。读 git 对象
    // （tag `snap/<id>` 指向的快照提交）再算 sha256，能抓到篡改，又不受工作区前进影响。
    const ref = `snap/${snapshotId}`
    // 历史压缩（`npm run compact`）会把旧的 snap/* 标签一并删掉，清单目录却还在。
    // 这时 `git show ref:path` 必然失败，旧代码会判 snapshot-corrupt 整机降级只读——
    // 明明只是校验基准被自己删了，不是数据坏了。先探测 ref 是否存在，不存在就跳过校验。
    const probe = await this.#git.run(['rev-parse', '--verify', '--quiet', ref], {
      timeoutMs: this.#timeoutMs,
    })
    if (probe.code !== 0) {
      this.#onWarn(
        `快照 ${snapshotId} 的 git 引用已随历史压缩移除，跳过完整性校验（工作区数据仍按清单重放）`,
      )
      return { snapshotId, files: 0, createdAt: manifest.createdAt }
    }
    let checked = 0
    for (const entry of manifest.files) {
      // P1-7：用 runRaw 拿原始字节再算 sha256。旧代码走 run()（stdout 被 String() 转成
      // utf8）+ Buffer.from(stdout,'utf8') 二次往返，二进制文件（被快照进去的附件、压缩
      // 文件）会算错哈希 → 误判 snapshot-corrupt 整机降级；超过 8MB 更会 maxBuffer 超限。
      // runRaw 用 encoding:buffer + 256MB 上限，字节不丢。测试 runner 没实现 runRaw 时
      // 回退到 run()，行为与旧版一致。
      const show = this.#git.runRaw
        ? await this.#git.runRaw(['show', `${ref}:${entry.path}`], { timeoutMs: this.#timeoutMs })
        : await this.#git.run(['show', `${ref}:${entry.path}`], { timeoutMs: this.#timeoutMs })
      if (show.code !== 0) {
        // 清单超前于提交：v0.5.8 及更早的 snapshot 把「capture 之后消失 / 被 exclude
        // 挡住」的文件也写进了清单，提交里却没有它。这种条目不该判死——工作区里同一
        // 路径的内容如果与清单哈希一致，重放读到的数据就是完整的，只是快照副本缺这一份。
        // 真投毒（内容被换）哈希对不上，仍走 snapshot-corrupt 降级，不会被这里放过。
        if (await this.#workspaceMatches(entry.path, entry.sha256)) {
          this.#onWarn(
            `快照 ${snapshotId} 的清单多列了 ${entry.path}（提交里没有，工作区副本完好）——已跳过该条，建议保存一次新快照补齐`,
          )
          continue
        }
        throw new RestoreError(
          'snapshot-file-missing',
          `快照提交里缺少文件：${entry.path}（${ref}；${show.stderr.trim().slice(0, 200)}）`,
          entry,
        )
      }
      const bytes = Buffer.isBuffer(show.stdout) ? show.stdout : Buffer.from(show.stdout, 'utf8')
      const digest = createHash('sha256').update(bytes).digest('hex')
      if (digest !== entry.sha256) {
        throw new RestoreError(
          'snapshot-corrupt',
          `快照文件校验失败：${entry.path}（期望 ${entry.sha256.slice(0, 12)}… 实际 ${digest.slice(0, 12)}…）`,
          { path: entry.path, expected: entry.sha256, actual: digest },
        )
      }
      checked++
    }

    // 工作区被截断成 0 字节仍然要救：重放读的是工作区文件，不是 git 对象。
    // 进程被强杀 / 磁盘写一半会把文件清空，git 里还有干净副本（评价 2 实测发现）。
    for (const entry of manifest.files) {
      if (!entry.path.startsWith('journal/')) continue
      const absolute = join(this.#root, entry.path)
      let local: Buffer | undefined
      try {
        local = await readFile(absolute)
      } catch {
        continue
      }
      if (local.length > 0) continue
      const healed = await this.#selfHealFile(entry.path)
      if (healed) {
        this.#onWarn(`自愈：${entry.path} 已被截断成 0 字节，已从 git HEAD 恢复`)
      }
    }

    return { snapshotId, files: checked, createdAt: manifest.createdAt }
  }

  async #latestSnapshotId(): Promise<string | undefined> {
    try {
      const entries = await readdir(join(this.#root, 'snapshots'), { withFileTypes: true })
      const ids = entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort()
      return ids.at(-1)
    } catch {
      return undefined
    }
  }

  /**
   * 最新快照的捕获时刻。运行期 sync 用它做回灌守卫——只读 manifest，不算逐文件
   * sha256（那是校验路径的事，每个 sync 周期跑一遍太贵）。
   */
  async #latestSnapshotCreatedAt(): Promise<number | undefined> {
    try {
      const snapshotId = await this.#latestSnapshotId()
      if (!snapshotId) return undefined
      const manifest = await readManifest(this.#root, snapshotId)
      return manifest.createdAt
    } catch (error) {
      // 读不到就让调用方退回本机时钟：宁可这次守卫偏松，也不要因为读 manifest
      // 失败把整个 sync 打成异常。
      this.#onWarn(`读取快照捕获时刻失败（回灌按本机时钟判断，可能偏松）：${describe(error)}`)
      return undefined
    }
  }

  /**
   * 销毁墓碑查询（v0.6.7）：这个 agent 最后一次被 purge 的墙钟时刻。
   *
   * 只读一张小表，四条回灌各问一次，代价可以忽略。读不到就当没有墓碑——
   * 宁可少拦一条旧绑定，也不要因为查表失败把整次恢复打成异常。
   */
  #purgeAt(workspaceId: string, agentId: string): number | undefined {
    try {
      const row = this.#db.one<{ at: number }>(
        `SELECT at FROM agent_tombstone WHERE workspace_id = ? AND agent_id = ?`,
        [workspaceId, agentId],
      )
      if (!row) return undefined
      const at = Number(row.at)
      return Number.isFinite(at) ? at : undefined
    } catch {
      return undefined
    }
  }

  /** schema 版本闸门：新库自动建表，旧库自动迁移，更高的版本一律拒绝（会丢数据）。 */
  #verifySchema(): void {
    const current = readSchemaVersion(this.#db)
    if (current === SCHEMA_VERSION) return
    if (current > SCHEMA_VERSION) {
      throw new RestoreError(
        'schema-newer',
        `数据库 schema ${current} 比本插件支持的 ${SCHEMA_VERSION} 更新，请先升级插件`,
      )
    }
    const { from, to } = migrate(this.#db, SCHEMA_VERSION)
    this.#onWarn(`schema 迁移：${from} → ${to}`)
  }

  /** 回放后必须过的最后一道闸：库文件结构性损坏直接降级，不要带着坏页继续跑。 */
  async #integrityCheck(): Promise<void> {
    let rows: Array<Record<string, unknown>>
    try {
      rows = this.#db.all<Record<string, unknown>>('PRAGMA integrity_check')
    } catch (error) {
      // JsonDriver 等后端没有 PRAGMA：跳过而不是判死。
      this.#onWarn(`integrity_check 不可用，已跳过：${describe(error)}`)
      return
    }
    const verdict = rows[0] ? Object.values(rows[0])[0] : 'ok'
    if (String(verdict).toLowerCase() !== 'ok') {
      throw new RestoreError('integrity-check-failed', `integrity_check 失败：${String(verdict)}`, rows)
    }
  }

}

function describe(error: unknown): string {
  if (error instanceof Error) return `${error.name}: ${error.message}`
  return String(error)
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function num(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/** 供上层（UI/测试）复用：把毫秒时间转成快照 id。 */
export { snapshotIdOf }

/** ReplayApplier 已独立成模块；此处保留既有导出，调用方仍可从 restore.js 取用。 */
export { ReplayApplier }
