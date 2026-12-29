/**
 * dsh-shared-memories — 本地快照引擎（无 Git）
 * ---------------------------------------------------------------------------
 * 一个快照就是一份自包含的文件副本：`snapshots/<id>/files/...` + `manifest.json`
 * （列出每个文件的相对路径、sha256、字节数）。capture → commit → rotate：
 *
 *   - capture(): 只读计算清单，不改工作区；同一时刻重复调用会拿到不同 id。
 *   - commit():  重新读取源文件逐字节复制到 staging，重算哈希写清单，最后整目录 rename
 *                到最终位置。清单与实际副本永远一致（先写全再原子换名）。
 *   - rotate():  只保留最新 keep（默认 3）个本地副本快照，旧目录直接删除；没有 Pin。
 *
 * 回滚：先把当前状态再拍成一个 `pre-rollback` 安全快照，再校验目标副本全部文件的
 * sha256，然后用 staging 整体替换 journal/persona/rules/state 四个受管目录，写
 * `journal.truncate` 截断墓碑和派生库延迟清理标记。memory.db（派生库）不进快照，
 * 下次启动由 journal 全量重放重建。
 */

import { copyFile, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import type { Dirent } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { SCHEMA_VERSION } from '../storage/schema.js'
import type { SkillBinding } from '../../shared/skills.js'
import { normalizeBindings } from '../../shared/skills.js'
import type { UserProfile } from '../../shared/user-profile.js'
import type { PersonaIdentity } from '../../shared/persona-identity.js'
import type { Journal } from '../../shared/journal.js'
import {
  SNAPSHOT_FORMAT_VERSION,
  hashFile,
  readManifest,
  snapshotFilesPath,
  snapshotIdOf,
  toPosixPath,
  type SnapshotFileEntry,
  type SnapshotManifest,
  type SnapshotSummary,
  type SnapshotTrigger,
} from './manifest.js'

/** 多智能体总览：快照时必须覆盖所有已注册 agent 的人格、技能与会话。 */
export interface SnapshotAgentState {
  readonly agentId: string
  readonly workspaceIds?: readonly string[]
  readonly persona?: Readonly<Record<string, unknown>>
  readonly sessions?: readonly string[]
  readonly skills?: readonly SkillBinding[]
}

export interface SnapshotState {
  readonly agents: readonly SnapshotAgentState[]
  readonly userProfiles?: readonly UserProfile[]
  readonly personaIdentities?: readonly PersonaIdentity[]
  readonly extraFiles?: readonly string[]
}

export interface SnapshotEngineOptions {
  readonly root: string
  readonly deviceId: string
  readonly schemaVersion?: number
  /** 本地副本快照保留个数，默认 3。 */
  readonly keep?: number
  /** 单次快照体积上限，默认 256MB。 */
  readonly maxBytes?: number
  readonly clock?: () => number
  readonly onWarn?: (message: string) => void
  readonly journal?: Journal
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
  readonly removed: readonly string[]
}

export interface RollbackResult {
  readonly snapshotId: string
  readonly safetySnapshotId: string
}

/** 受管目录：只有这四个顶层目录进入快照副本，避免把用户目录里的无关文件卷进来。 */
const SNAPSHOT_ROOTS = ['journal', 'persona', 'rules', 'state'] as const
type ManagedRoot = (typeof SNAPSHOT_ROOTS)[number]

/** 保留旧版启动清理所需的标记：回滚后派生库在下次 boot 开库前清理并从 journal 重放。 */
export const DERIVED_RESET_MARKER = '.derived-reset-pending'

export async function hasPendingDerivedReset(root: string): Promise<boolean> {
  try {
    await stat(join(root, DERIVED_RESET_MARKER))
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

export async function markPendingDerivedReset(root: string): Promise<void> {
  await mkdir(root, { recursive: true })
  await writeFile(join(root, DERIVED_RESET_MARKER), `${new Date().toISOString()}\n`, 'utf8')
}

export async function applyPendingDerivedReset(root: string): Promise<boolean> {
  if (!(await hasPendingDerivedReset(root))) return false
  for (const name of ['memory.db', 'memory.db-wal', 'memory.db-shm']) {
    await rm(join(root, name), { force: true })
  }
  await rm(join(root, DERIVED_RESET_MARKER), { force: true })
  return true
}

function isInsideRoot(rel: string): boolean {
  if (rel.length === 0 || rel.startsWith('/') || rel.includes('\0')) return false
  const normalized = rel.replace(/\\/g, '/')
  if (/^[A-Za-z]:/.test(normalized)) return false
  const parts = normalized.split('/')
  if (parts.some((part) => part === '' || part === '.' || part === '..')) return false
  return (SNAPSHOT_ROOTS as readonly string[]).includes(parts[0]!)
}

function kindOf(path: string): SnapshotFileEntry['kind'] {
  const top = path.split('/')[0]
  if (top === 'journal') return 'journal'
  if (top === 'persona') return 'persona'
  if (top === 'rules') return 'rules'
  if (top === 'state') return 'state'
  return 'meta'
}

function triggerLabel(trigger: SnapshotTrigger): string {
  switch (trigger) {
    case 'interval':
      return '定时'
    case 'idle':
      return '空闲'
    case 'shutdown':
      return '关机'
    case 'manual':
      return '手动'
    case 'pre-rollback':
      return '回退前'
    default:
      return String(trigger)
  }
}

function sanitizeName(raw: string): string {
  return raw.replace(/[^0-9A-Za-z._-]/g, '_').slice(0, 80) || 'unknown'
}

export class SnapshotEngine {
  readonly #root: string
  readonly #deviceId: string
  readonly #schemaVersion: number
  #keep: number
  readonly #maxBytes: number
  readonly #clock: () => number
  readonly #onWarn: (message: string) => void
  readonly #journal: Journal | undefined
  readonly #collectState: (() => Promise<SnapshotState> | SnapshotState) | undefined

  constructor(options: SnapshotEngineOptions) {
    this.#root = options.root
    this.#deviceId = options.deviceId
    this.#schemaVersion = options.schemaVersion ?? SCHEMA_VERSION
    this.#keep = Math.max(1, options.keep ?? 3)
    this.#maxBytes = options.maxBytes ?? 268_435_456
    this.#clock = options.clock ?? Date.now
    this.#onWarn = options.onWarn ?? (() => {})
    this.#journal = options.journal
    this.#collectState = options.collectState
  }

  /** 设置页修改保留数量后立即套用；下一次快照或清理时生效。 */
  applyKeep(keep: number): void {
    if (Number.isFinite(keep)) this.#keep = Math.max(1, Math.floor(keep))
  }

  get root(): string {
    return this.#root
  }

  /** 采集：把状态落成受管文件并生成带 sha256 的清单；不改快照目录。 */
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
        `快照体积 ${(totals.bytes / 1024 / 1024).toFixed(1)}MB 超过上限 ${(
          this.#maxBytes / 1024 / 1024
        ).toFixed(1)}MB；可用 snapshot.maxBytes 调整上限`,
        { bytes: totals.bytes, maxBytes: this.#maxBytes },
      )
    }
    const journalSeq = await this.#collectJournalSeq()
    const agentIds = Array.from(new Set(state.agents.map((agent) => agent.agentId))).sort()
    const workspaceIds = Array.from(
      new Set(state.agents.flatMap((agent) => [...(agent.workspaceIds ?? [])])),
    ).sort()
    const manifest: SnapshotManifest = {
      version: SNAPSHOT_FORMAT_VERSION,
      snapshotId,
      createdAt: at,
      device: this.#deviceId,
      trigger,
      schemaVersion: this.#schemaVersion,
      agentIds,
      workspaceIds,
      journalSeq,
      files,
      totals,
      summary: `${triggerLabel(trigger)} · ${totals.files} 个文件`,
    }
    return manifest
  }

  /**
   * 提交：把清单里的源文件逐字节写入 staging 副本目录，按实际副本重算清单，
   * 全部写完后再整目录 rename 到最终快照目录。
   * capture 之后消失的源文件会从清单剔除并告警；复制失败不会留下半个快照。
   */
  async commit(manifest: SnapshotManifest): Promise<SnapshotManifest> {
    const snapshotsDir = join(this.#root, 'snapshots')
    await mkdir(snapshotsDir, { recursive: true })
    const token = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
    const stage = join(snapshotsDir, `.${manifest.snapshotId}.tmp-${token}`)
    const stageFiles = join(stage, 'files')
    try {
      await mkdir(stageFiles, { recursive: true })
      const kept: SnapshotFileEntry[] = []
      for (const entry of manifest.files) {
        if (!isInsideRoot(entry.path)) {
          this.#onWarn(`快照清单包含非法路径，已忽略：${entry.path}`)
          continue
        }
        const source = join(this.#root, ...entry.path.split('/'))
        let buffer: Buffer
        try {
          buffer = await readFile(source)
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
            this.#onWarn(`已从清单剔除：${entry.path}（采集后消失）`)
            continue
          }
          throw error
        }
        const target = join(stageFiles, ...entry.path.split('/'))
        await mkdir(join(target, '..'), { recursive: true })
        await writeFile(target, buffer)
        const sha256 = createHash('sha256').update(buffer).digest('hex')
        kept.push({ ...entry, sha256, bytes: buffer.byteLength, kind: kindOf(entry.path) })
      }
      const totals = kept.reduce(
        (acc, file) => ({ files: acc.files + 1, bytes: acc.bytes + file.bytes }),
        { files: 0, bytes: 0 },
      )
      if (totals.bytes > this.#maxBytes) {
        throw new SnapshotError(
          'snapshot-too-large',
          `快照体积 ${(totals.bytes / 1024 / 1024).toFixed(1)}MB 超过上限 ${(
            this.#maxBytes / 1024 / 1024
          ).toFixed(1)}MB`,
        )
      }
      const finalManifest: SnapshotManifest = {
        ...manifest,
        files: kept,
        totals,
        summary: `${triggerLabel(manifest.trigger)} · ${totals.files} 个文件`,
      }
      await writeFile(join(stage, 'manifest.json'), `${JSON.stringify(finalManifest, null, 2)}\n`, 'utf8')
      const finalDir = join(snapshotsDir, manifest.snapshotId)
      try {
        await stat(finalDir)
        throw new SnapshotError('snapshot-exists', `快照 ${manifest.snapshotId} 已存在`)
      } catch (error) {
        if (error instanceof SnapshotError) throw error
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      }
      await rename(stage, finalDir)
      return finalManifest
    } catch (error) {
      await rm(stage, { recursive: true, force: true }).catch(() => {})
      throw error
    }
  }

  /** 拍一个完整快照并做滑窗清理。 */
  async snapshot(trigger: SnapshotTrigger): Promise<SnapshotResult> {
    const manifest = await this.capture(trigger)
    const finalManifest = await this.commit(manifest)
    const removed = await this.rotate()
    return { manifest: finalManifest, removed }
  }

  /** 只保留最新 keep 个有效 v2 本地快照；被 protectedId 指定的一次性保护不删。 */
  async rotate(protectedIds: readonly string[] = []): Promise<string[]> {
    const ids = await this.#listSnapshotIds()
    const valid: { id: string; createdAt: number }[] = []
    for (const id of ids) {
      try {
        const manifest = await readManifest(this.#root, id)
        valid.push({ id: manifest.snapshotId, createdAt: manifest.createdAt })
      } catch {
        // 旧版 Git 快照（v1）或未完成临时目录不属于本地副本池；当清白旧数据跳过，不删用户旧快照。
      }
    }
    valid.sort((a, b) => (b.createdAt - a.createdAt) || b.id.localeCompare(a.id))
    const keepSet = new Set(valid.slice(0, this.#keep).map((item) => item.id))
    for (const id of protectedIds) keepSet.add(id)
    const removed: string[] = []
    for (const item of valid) {
      if (keepSet.has(item.id)) continue
      try {
        await rm(join(this.#root, 'snapshots', item.id), { recursive: true, force: true })
        removed.push(item.id)
      } catch (error) {
        this.#onWarn(`删除快照目录 ${item.id} 失败（下次 rotate 重试）：${error instanceof Error ? error.message : String(error)}`)
      }
    }
    return removed
  }

  /** UI 时间轴数据源：按时间倒序；只列出本机副本快照（v2），旧 v1 目录忽略。 */
  async history(): Promise<SnapshotSummary[]> {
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
        })
      } catch (error) {
        // version 1（旧 Git 快照）不是错误，也不展示；仅提示真正的 v2 清单损坏。
        const message = error instanceof Error ? error.message : String(error)
        if (!message.includes('version 2')) this.#onWarn(`快照清单不可读（${id}）：${message}`)
      }
    }
    return out.sort((a, b) => b.createdAt - a.createdAt)
  }

  /**
   * 一键回退。
   * 1) 先拍 `pre-rollback` 安全快照（保留目标快照不被滑窗清掉），
   * 2) 逐文件校验目标副本 sha256（任何缺失/篡改都拒绝回退），
   * 3) staging 整目录替换四个受管目录，然后写截断墓碑 + 延迟清库标记。
   */
  async rollback(snapshotId: string): Promise<RollbackResult> {
    if (await hasPendingDerivedReset(this.#root)) {
      throw new SnapshotError('rollback-pending', '已回退过一次，请先重启 DSH 让派生库重建后再操作')
    }
    const journal = this.#journal
    try {
      await journal?.flush()
    } catch (cause) {
      this.#onWarn(`回退前 flush journal 失败：${cause instanceof Error ? cause.message : String(cause)}`)
    }
    const work = async (): Promise<RollbackResult> => {
      await this.#assertSnapshotExists(snapshotId)
      const safety = await this.snapshotProtected('pre-rollback', [snapshotId])
      await this.#assertSnapshotExists(snapshotId)
      const sourceManifest = await readManifest(this.#root, snapshotId)
      if (sourceManifest.snapshotId !== snapshotId) {
        throw new SnapshotError('snapshot-corrupt', `快照 ${snapshotId} 的清单与目录名不一致`)
      }
      const payloads = await this.#readVerifiedPayloads(snapshotId, sourceManifest)
      const token = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
      const stage = join(this.#root, `.rollback-stage-${token}`)
      const backup = join(this.#root, `.rollback-backup-${token}`)
      const movedOld = new Set<ManagedRoot>()
      const installedNew = new Set<ManagedRoot>()
      try {
        await mkdir(stage, { recursive: true })
        for (const dir of SNAPSHOT_ROOTS) await mkdir(join(stage, dir), { recursive: true })
        for (const payload of payloads) {
          const target = join(stage, ...payload.path.split('/'))
          await mkdir(join(target, '..'), { recursive: true })
          await writeFile(target, payload.data)
        }
        await mkdir(backup, { recursive: true })
        for (const dir of SNAPSHOT_ROOTS) {
          const current = join(this.#root, dir)
          let exists = true
          try {
            await stat(current)
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') exists = false
            else throw error
          }
          if (exists) {
            await rename(current, join(backup, dir))
            movedOld.add(dir)
          }
          await rename(join(stage, dir), current)
          installedNew.add(dir)
        }
      } catch (error) {
        // 只撤销已经动过的目录；还没轮到的目录仍在原位，绝不能删除。
        for (const dir of SNAPSHOT_ROOTS) {
          const current = join(this.#root, dir)
          try {
            if (installedNew.has(dir)) await rm(current, { recursive: true, force: true })
            if (movedOld.has(dir)) await rename(join(backup, dir), current)
          } catch {
            // 回滚失败后的恢复尽力而为；下面继续抛原始错误。
          }
        }
        await rm(stage, { recursive: true, force: true }).catch(() => {})
        await rm(backup, { recursive: true, force: true }).catch(() => {})
        throw error
      }
      await rm(backup, { recursive: true, force: true }).catch(() => {})
      await rm(stage, { recursive: true, force: true }).catch(() => {})
      await markPendingDerivedReset(this.#root)
      if (journal) {
        await journal.realignClock()
        try {
          await journal.appendWithinGate({
            op: 'journal.truncate',
            truncateSeq: sourceManifest.journalSeq?.[this.#deviceId] ?? 0,
            truncateAt: sourceManifest.createdAt,
            snapshotId,
          })
        } catch (cause) {
          this.#onWarn(`回退截断墓碑写入失败：${cause instanceof Error ? cause.message : String(cause)}`)
        }
      }
      return { snapshotId, safetySnapshotId: safety.manifest.snapshotId }
    }
    // 快照与回退都在 gate 内顺序执行；journal.withGate 不允许嵌套，snapshotProtected 不自己拿锁。
    return journal ? journal.withGate(work) : work()
  }

  /** snapshot() 的带保护版：rotate 不删除 protectedIds，避免「拍安全快照把回退目标清掉」。 */
  private async snapshotProtected(trigger: SnapshotTrigger, protectedIds: readonly string[]): Promise<SnapshotResult> {
    const manifest = await this.capture(trigger)
    const finalManifest = await this.commit(manifest)
    const removed = await this.rotate(protectedIds)
    return { manifest: finalManifest, removed }
  }

  // ── 内部 ────────────────────────────────────────────────────────────────

  /** 读取并校验目标快照全部副本文件；返回每个文件的相对路径与字节。 */
  async #readVerifiedPayloads(
    snapshotId: string,
    manifest: SnapshotManifest,
  ): Promise<{ path: string; data: Buffer }[]> {
    const filesDir = snapshotFilesPath(this.#root, snapshotId)
    const out: { path: string; data: Buffer }[] = []
    if (manifest.version !== SNAPSHOT_FORMAT_VERSION || !Array.isArray(manifest.files)) {
      throw new SnapshotError('snapshot-corrupt', `快照 ${snapshotId} 的清单格式不支持`)
    }
    for (const entry of manifest.files) {
      if (
        !entry ||
        typeof entry !== 'object' ||
        typeof entry.path !== 'string' ||
        typeof entry.sha256 !== 'string' ||
        typeof entry.bytes !== 'number'
      ) {
        throw new SnapshotError('snapshot-corrupt', `快照 ${snapshotId} 的文件清单项不完整`)
      }
      if (!isInsideRoot(entry.path)) {
        throw new SnapshotError('snapshot-corrupt', `快照 ${snapshotId} 含非法路径：${entry.path}`)
      }
      const file = join(filesDir, ...entry.path.split('/'))
      let data: Buffer
      try {
        data = await readFile(file)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
          throw new SnapshotError('snapshot-file-missing', `快照 ${snapshotId} 缺少文件副本：${entry.path}`)
        }
        throw error
      }
      const sha256 = createHash('sha256').update(data).digest('hex')
      if (sha256 !== entry.sha256 || data.byteLength !== entry.bytes) {
        throw new SnapshotError('snapshot-corrupt', `快照 ${snapshotId} 的文件副本校验失败：${entry.path}`, {
          path: entry.path,
          expected: entry.sha256,
          actual: sha256,
        })
      }
      out.push({ path: entry.path, data })
    }
    return out
  }

  async #assertSnapshotExists(snapshotId: string): Promise<void> {
    try {
      const manifest = await readManifest(this.#root, snapshotId)
      if (manifest.snapshotId !== snapshotId) throw new Error('id mismatch')
    } catch {
      throw new SnapshotError('snapshot-not-found', `找不到本地快照 ${snapshotId}`, { snapshotId })
    }
  }

  /** 列出 snapshots/ 下所有非隐藏目录名（含旧 v1，用于唯一 id 与读取过滤）。 */
  async #listSnapshotIds(): Promise<string[]> {
    try {
      const entries = await readdir(join(this.#root, 'snapshots'), { withFileTypes: true })
      return entries.filter((entry) => entry.isDirectory() && !entry.name.startsWith('.')).map((entry) => entry.name)
    } catch {
      return []
    }
  }

  async #uniqueSnapshotId(at: number): Promise<string> {
    const base = `${snapshotIdOf(at)}-${sanitizeName(this.#deviceId)}`
    const existing = new Set(await this.#listSnapshotIds())
    if (!existing.has(base)) return base
    for (let n = 2; n < 10000; n += 1) {
      const candidate = `${base}-${n}`
      if (!existing.has(candidate)) return candidate
    }
    throw new SnapshotError('snapshot-id-exhausted', '同一秒内快照 id 已用尽')
  }

  /** 把多智能体状态写成受管文件，使其进入 sha256 清单。 */
  async #materializeState(): Promise<SnapshotState> {
    if (!this.#collectState) return { agents: [] }
    const state = await this.#collectState()
    const personaDir = join(this.#root, 'persona')
    const stateDir = join(this.#root, 'state', this.#deviceId)
    await mkdir(personaDir, { recursive: true })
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
          agents: state.agents.map((agent) => ({
            agentId: agent.agentId,
            workspaceIds: agent.workspaceIds ?? [],
            sessions: agent.sessions ?? [],
            hasPersona: Boolean(agent.persona),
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
      `${JSON.stringify({ version: 1, identities }, null, 2)}\n`,
      'utf8',
    )
  }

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
      `${JSON.stringify({ version: 1, profiles }, null, 2)}\n`,
      'utf8',
    )
  }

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

  /** 只收集四个受管目录下的普通文件，避免把用户数据根里的无关文件卷进快照。 */
  async #collectFiles(state: SnapshotState): Promise<SnapshotFileEntry[]> {
    const out: SnapshotFileEntry[] = []
    const walk = async (dir: string): Promise<void> => {
      let entries: Dirent[]
      try {
        entries = await readdir(dir, { withFileTypes: true })
      } catch {
        return
      }
      for (const entry of entries) {
        const absolute = join(dir, entry.name)
        if (entry.isDirectory()) {
          await walk(absolute)
          continue
        }
        if (!entry.isFile()) continue
        try {
          const { sha256, bytes } = await hashFile(absolute)
          const path = toPosixPath(this.#root, absolute)
          out.push({ path, sha256, bytes, kind: kindOf(path) })
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue
          throw error
        }
      }
    }
    for (const dir of SNAPSHOT_ROOTS) await walk(join(this.#root, dir))
    for (const extra of state.extraFiles ?? []) {
      const absolute = join(this.#root, extra)
      try {
        const { sha256, bytes } = await hashFile(absolute)
        const path = toPosixPath(this.#root, absolute)
        if (isInsideRoot(path)) out.push({ path, sha256, bytes, kind: kindOf(path) })
      } catch {
        this.#onWarn(`额外文件不存在，已跳过：${extra}`)
      }
    }
    return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  }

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
            // 坏行由恢复流程自己报告。
          }
        }
      }
      out[device] = max
    }
    return out
  }
}
