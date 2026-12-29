/**
 * dsh-shared-memories — 恢复引擎（本地副本快照）
 * ---------------------------------------------------------------------------
 * "开机即还原" 的读半边。顺序不能改：
 *
 *   找到最新版本 2 快照 → 逐文件校验快照副本 sha256 →（必要时把被截断成 0 字节的
 *   journal 文件用已校验副本自愈）→ 校验 schema 版本 → 全量回放 journal
 *   → 回灌 persona/state → PRAGMA integrity_check → ready
 *
 * 任何一步失败 → `degraded`（只读 + 允许重试）。**绝不静默启动**：半个快照灌进
 * 时间树比直接报错危险一万倍，因为用户会以为"记忆在，只是少了点"。
 *
 * 旧的 version 1（Git 快照）目录只忽略、不迁移、不删除；工作区 .git 与旧快照都
 * 留在原处由用户自行处置。本引擎不调用任何外部 Git 进程。
 */

import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { dirname, join } from 'node:path'
import type { SqlDriver } from '../../shared/types.js'
import type { Journal } from '../../shared/journal.js'
import { readSchemaVersion, migrate, SCHEMA_VERSION } from '../storage/schema.js'
import { RestoreBarrier, type RestorePhase } from './barrier.js'
import {
  SNAPSHOT_FORMAT_VERSION,
  snapshotFilesPath,
  snapshotIdOf,
  type SnapshotFileEntry,
  type SnapshotManifest,
} from './manifest.js'
import { rehydratePersonaFromRepo } from '../memory/rehydrate/persona-rehydrate.js'
import { rehydrateSkillsFromRepo } from '../memory/rehydrate/skill-rehydrate.js'
import { rehydrateUserProfilesFromRepo } from '../memory/rehydrate/user-profile-rehydrate.js'
import { rehydratePersonaIdentitiesFromRepo } from '../memory/rehydrate/persona-identity-rehydrate.js'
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
  readonly onWarn?: (message: string) => void
  /** 校验快照哈希时是否允许"没有快照"（全新设备首次启动）。 */
  readonly allowMissingSnapshot?: boolean
}

const ALLOWED_ROOTS = new Set(['journal', 'persona', 'rules', 'state'])

function safeEntryPath(path: string): boolean {
  if (path.length === 0 || path.startsWith('/') || path.includes('\0')) return false
  const normalized = path.replace(/\\/g, '/')
  if (/^[A-Za-z]:/.test(normalized)) return false
  const parts = normalized.split('/')
  if (parts.some((part) => part === '' || part === '.' || part === '..')) return false
  return ALLOWED_ROOTS.has(parts[0]!)
}

function isV1Manifest(value: unknown): boolean {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { version?: unknown }).version === 1
  )
}

export class RestoreEngine {
  readonly #root: string
  readonly #db: SqlDriver
  readonly #journal: Journal
  readonly #barrier: RestoreBarrier
  readonly #onWarn: (message: string) => void
  readonly #allowMissingSnapshot: boolean

  #lastOutcome: RestoreOutcome | undefined
  constructor(options: RestoreEngineOptions) {
    this.#root = options.root
    this.#db = options.db
    this.#journal = options.journal
    this.#barrier = options.barrier
    this.#onWarn = options.onWarn ?? (() => {})
    this.#allowMissingSnapshot = options.allowMissingSnapshot ?? true
  }

  get lastOutcome(): RestoreOutcome | undefined {
    return this.#lastOutcome
  }

  /** 启动恢复。不抛异常：失败被翻译成 degraded，调用方读 outcome 决定是否挂黄条。 */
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

  /** 校验 + 回放（幂等，可反复调用）。 */
  async verifyAndReplay(): Promise<{ snapshotId?: string; files: number; records: number }> {
    const verified = await this.#verifySnapshotHashes()
    this.#verifySchema()

    // memory.db 是派生库，不进快照；每次都从 journal 全量重放，重建到最新状态。
    const records = await this.#journal.readMerged()
    const applier = new ReplayApplier(this.#db)
    const stats = applier.apply(records)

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

    const skills = await rehydrateSkillsFromRepo({
      db: this.#db,
      root: this.#root,
      onWarn: this.#onWarn,
      capturedAt: verified.createdAt,
    })

    const profiles = await rehydrateUserProfilesFromRepo({
      db: this.#db,
      root: this.#root,
      onWarn: this.#onWarn,
      capturedAt: verified.createdAt,
    })
    if (profiles.present) {
      this.#onWarn(`用户画像回灌：${profiles.profiles} 个工作区`)
    }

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
   * 逐文件校验最新 v2 快照的副本哈希。
   * 副本损坏/缺失一律拒绝并进入 degraded；不回退到更老快照、更不拿工作区或外部仓库兜底。
   */
  async #verifySnapshotHashes(): Promise<{
    snapshotId?: string
    files: number
    createdAt?: number
  }> {
    const latest = await this.#latestSnapshot()
    if (!latest) {
      if (this.#allowMissingSnapshot) {
        this.#onWarn('未发现任何本地副本快照，按首次启动处理')
        return { files: 0, createdAt: undefined }
      }
      throw new RestoreError('snapshot-missing', '数据根里没有任何本地快照')
    }
    const { manifest } = latest
    const snapshotId = manifest.snapshotId
    if (manifest.version !== SNAPSHOT_FORMAT_VERSION || !Array.isArray(manifest.files)) {
      throw new RestoreError('snapshot-corrupt', `快照 ${snapshotId} 的清单格式不支持`)
    }
    const filesDir = snapshotFilesPath(this.#root, snapshotId)
    let checked = 0
    const verifiedJournal: { entry: SnapshotFileEntry; data: Buffer }[] = []
    for (const entry of manifest.files) {
      if (
        !entry ||
        typeof entry !== 'object' ||
        typeof entry.path !== 'string' ||
        typeof entry.sha256 !== 'string' ||
        typeof entry.bytes !== 'number'
      ) {
        throw new RestoreError('snapshot-corrupt', `快照 ${snapshotId} 的文件清单项不完整`, entry)
      }
      if (!safeEntryPath(entry.path)) {
        throw new RestoreError('snapshot-corrupt', `快照 ${snapshotId} 含非法路径：${entry.path}`, entry)
      }
      let data: Buffer
      try {
        data = await readFile(join(filesDir, ...entry.path.split('/')))
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
          throw new RestoreError('snapshot-file-missing', `快照 ${snapshotId} 缺少文件副本：${entry.path}`, entry)
        }
        throw error
      }
      const digest = createHash('sha256').update(data).digest('hex')
      if (digest !== entry.sha256 || data.byteLength !== entry.bytes) {
        throw new RestoreError(
          'snapshot-corrupt',
          `快照文件校验失败：${entry.path}（期望 ${entry.sha256.slice(0, 12)}… 实际 ${digest.slice(0, 12)}…）`,
          { path: entry.path, expected: entry.sha256, actual: digest },
        )
      }
      if (entry.path.startsWith('journal/')) verifiedJournal.push({ entry, data })
      checked++
    }

    // 工作区被截断成 0 字节或 journal 分片缺失时，重放会读不到内容；用刚刚校验过的
    // 快照副本自愈（只修 journal/ 分片，不动 persona/rules/state 的工作区前进）。
    for (const { entry, data } of verifiedJournal) {
      const absolute = join(this.#root, ...entry.path.split('/'))
      let local: Buffer | undefined
      let missing = false
      try {
        local = await readFile(absolute)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') missing = true
      }
      if (!missing && local !== undefined && local.length > 0) continue
      await mkdir(dirname(absolute), { recursive: true })
      await writeFile(absolute, data)
      this.#onWarn(
        missing
          ? `自愈：${entry.path} 本机缺失，已从快照 ${snapshotId} 的校验副本恢复`
          : `自愈：${entry.path} 已被截断成 0 字节，已从快照 ${snapshotId} 的校验副本恢复`,
      )
    }
    return { snapshotId, files: checked, createdAt: manifest.createdAt }
  }

  /** 找 pubs 的最新 v2 清单；旧 version 1（Git）目录忽略，不视为损坏。 */
  async #latestSnapshot(): Promise<{ snapshotId: string; manifest: SnapshotManifest } | undefined> {
    let entries
    try {
      entries = await readdir(join(this.#root, 'snapshots'), { withFileTypes: true })
    } catch {
      return undefined
    }
    const candidates: { snapshotId: string; manifest: SnapshotManifest }[] = []
    let corrupt: RestoreError | undefined
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue
      const id = entry.name
      let raw: string
      try {
        raw = await readFile(join(this.#root, 'snapshots', id, 'manifest.json'), 'utf8')
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue
        throw error
      }
      let parsed: unknown
      try {
        parsed = JSON.parse(raw)
      } catch (error) {
        // 旧快照损坏不应拖垮一份更新的完好快照；只有没有任何可用快照时才降级。
        corrupt ??= new RestoreError('manifest-corrupt', `快照 ${id} 的清单不是有效 JSON：${describe(error)}`)
        this.#onWarn(`跳过清单损坏的本地快照 ${id}`)
        continue
      }
      if (isV1Manifest(parsed)) continue
      if (
        typeof parsed !== 'object' ||
        parsed === null ||
        (parsed as { version?: unknown }).version !== SNAPSHOT_FORMAT_VERSION
      ) {
        corrupt ??= new RestoreError('manifest-corrupt', `快照 ${id} 的清单版本不受支持`)
        this.#onWarn(`跳过清单版本不受支持的本地快照 ${id}`)
        continue
      }
      const manifest = parsed as SnapshotManifest
      if (
        manifest.snapshotId !== id ||
        typeof manifest.createdAt !== 'number' ||
        !Number.isFinite(manifest.createdAt) ||
        !Array.isArray(manifest.files)
      ) {
        corrupt ??= new RestoreError('manifest-corrupt', `快照 ${id} 的清单字段不完整或与目录名不一致`)
        this.#onWarn(`跳过清单不完整的本地快照 ${id}`)
        continue
      }
      candidates.push({ snapshotId: id, manifest })
    }
    candidates.sort(
      (a, b) =>
        (b.manifest.createdAt ?? 0) - (a.manifest.createdAt ?? 0) ||
        b.snapshotId.localeCompare(a.snapshotId),
    )
    if (candidates.length > 0) return candidates[0]
    if (corrupt) throw corrupt
    return undefined
  }

  /** 销毁墓碑查询：这个 agent 最后一次被 purge 的墙钟时刻。 */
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

/** 供上层（UI/测试）复用：把毫秒时间转成快照 id。 */
export { snapshotIdOf }

/** ReplayApplier 已独立成模块；此处保留既有导出，调用方仍可从 restore.js 取用。 */
export { ReplayApplier }
