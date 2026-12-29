/**
 * Runtime：一次插件装配期内的可变状态集中地。
 * ---------------------------------------------------------------------------
 * 不在模块顶层放可变状态：每个 apply() 创建自己的 Runtime，显式传给各模块，
 * 这样同进程里多次装配互不串台，也方便测试。
 */

import { homedir, hostname } from 'node:os'
import { join, resolve } from 'node:path'
import type { Config as SharedConfig } from '../../config.js'
import type { Journal } from '../../shared/journal.js'
import { deriveWorkspaceId } from '../../shared/scope.js'
import type { SqlDriver } from '../../shared/types.js'
import type { DistillCursor } from '../distill/cursor.js'
import { DistillJobs } from '../distill/jobs.js'
import type { DistillService } from '../distill/service.js'
import type { Consolidator } from '../memory/consolidate.js'
import type { Importer } from '../memory/importer.js'
import type { PersonaIdentityStore } from '../memory/persona-identity.js'
import type { PitfallStore } from '../memory/pitfall.js'
import type { PoisonGuard } from '../memory/poison.js'
import type { SessionPolicyStore } from '../memory/session-policy.js'
import type { SkillRegistry } from '../memory/skill-registry.js'
import type { SkillsCatalogSource } from '../memory/console/context.js'
import type { TemporalTree } from '../memory/timetree.js'
import type { UserProfileStore } from '../memory/user-profile.js'
import type { RestoreEngine } from '../snapshot/restore.js'
import type { SnapshotEngine } from '../snapshot/engine.js'
import type { WorkspaceRegistryLike } from './host-bridge.js'

const DEVICE_ID_FALLBACK = 'local'

/** 装配期可变状态（集中管理，避免散落的模块级变量）。 */
export interface Runtime {
  root: string
  workspaceId: string
  deviceId: string
  db?: SqlDriver
  journal?: Journal
  tree?: TemporalTree
  snapshots?: SnapshotEngine
  restore?: RestoreEngine
  booted: boolean
  promptCache: Map<string, string>
  lastSnapshotAt: number
  /** journal 目录指纹（大小 + mtime 之和）：没变化就没必要再做一次快照。 */
  journalPrint: string
  snapshotInFlight: Promise<unknown> | undefined
  guard?: PoisonGuard
  importer?: Importer
  pitfalls?: PitfallStore
  /** 夜间整理器（V62-03 装配）：全库去重/近似合并/修剪，低频定时触发。 */
  consolidator?: Consolidator
  skills?: SkillRegistry
  /** 宿主 `skills` 服务的最小目录面（DSH 0.4 的 list()；缺失时 UI 降级为空目录）。 */
  skillsCatalog?: SkillsCatalogSource
  /**
   * 用户画像仓库（带 journal）。
   *
   * 单独挂在 runtime 上而不是每次 `new UserProfileStore(...)`：HTTP 写入必须走
   * **同一个带 journal 的实例**，否则接口改完画像、换机器恢复时却看不到这次修改
   * （journal 里没这条事件，得等下一次整库快照才补上）。
   */
  userProfile?: UserProfileStore
  /**
   * 会话身份 → 人格身份 的绑定表（带 journal）。
   *
   * 宿主里 `agent.id === agent.session.id`：新建会话就是一个新 agent id。
   * 没有这一层，新会话既读不到旧人格也读不到旧记忆（真机表现："换个会话人格就丢了"）。
   */
  identity?: PersonaIdentityStore
  /** 会话策略：无痕与归档提取策略（带 journal 不必要，策略是本地偏好）。 */
  policies?: SessionPolicyStore
  /** 深度提炼服务（惰性创建，因为要等 llm/session 服务就绪）。 */
  distill?: DistillService
  /** 提炼任务台账（进程内）。 */
  jobs: DistillJobs
  /**
   * 自动提炼水位：这个会话已经提炼到第几条 turn。
   *
   * 存在的理由很直白：归档才提炼 ＝ 用户不归档就一条记忆都没有。
   * 有了水位，才敢在每轮对话结束后自动跑增量提炼而不产生重复条目。
   */
  cursor?: DistillCursor
  /** 自动提炼的防抖定时器（按会话）。同一会话连发多轮只跑最后一次。 */
  autoTimers: Map<string, ReturnType<typeof setTimeout>>
  /**
   * 当前进程里活着的 agent 与会话。
   *
   * 为什么不能只靠 persona_state：`agent/created` 到第一次写记忆之间有一段空窗，
   * 此时人格表里还没有这个 Agent，快照就会漏掉它——设备 B 开机后"少了个人"。
   * 所以会话指针单独记在内存，快照时并进 SnapshotState。
   */
  liveAgents: Map<string, { sessions: Set<string>; lastSeenAt: number }>
  intervalSec: number
  /** 局部注入拿到的 workspaceRegistry（host.inject 回调里赋值，purge 时兜底用）。 */
  workspaceRegistry?: WorkspaceRegistryLike
}

/** `~` 展开；相对路径按 cwd 解析。 */
export function expandPath(path: string): string {
  const trimmed = path.trim()
  if (!trimmed) return join(homedir(), '.dsh', 'shared-memories')
  if (trimmed === '~') return homedir()
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return resolve(homedir(), trimmed.slice(2))
  }
  return resolve(trimmed)
}

/** 设备 id：显式配置优先，否则用主机名消毒后兜底 `local`。 */
export function resolveDeviceId(configured: string): string {
  const candidate = (configured || hostname() || DEVICE_ID_FALLBACK)
    .replace(/[^0-9A-Za-z_-]/g, '_')
    .slice(0, 64)
  return candidate.length >= 3 ? candidate : DEVICE_ID_FALLBACK
}

/** 按配置创建一次装配的 Runtime（初始状态与历史实现逐字段一致）。 */
export function createRuntime(config: SharedConfig): Runtime {
  const root = expandPath(config.repo.path)
  const workspaceId = deriveWorkspaceId(config.repo.workspaceRoot || process.cwd())
  const deviceId = resolveDeviceId('')

  return {
    root,
    workspaceId,
    deviceId,
    booted: false,
    promptCache: new Map(),
    lastSnapshotAt: 0,
    journalPrint: '',
    snapshotInFlight: undefined,
    liveAgents: new Map(),
    jobs: new DistillJobs(),
    autoTimers: new Map(),
    intervalSec: config.snapshot.intervalSec,
  }
}
