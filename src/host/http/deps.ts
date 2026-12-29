/**
 * dsh-shared-memories — HTTP 层依赖契约
 * ---------------------------------------------------------------------------
 * 这里只放类型：装配面（MemoriesApiDeps）、请求上下文与路由定义。
 * 运行时代码不反向依赖 router 或 handler，保证 HTTP 层内部无循环依赖。
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import type { SqlDriver, EmotionAttribution } from '../../shared/types.js'
import type { Config as SharedConfig } from '../../config.js'
import type { SettingKey, SettingValue } from '../settings-overrides.js'
import type { RestoreBarrier } from '../snapshot/barrier.js'
import type { SnapshotEngine } from '../snapshot/engine.js'
import type { RestoreEngine } from '../snapshot/restore.js'
import type { PitfallStore } from '../memory/pitfall.js'
import type { SkillRegistry } from '../memory/skill-registry.js'
import type { UserProfileStore } from '../memory/user-profile.js'
import type { PersonaIdentityStore } from '../memory/persona-identity.js'
import type { SessionPolicyStore } from '../memory/session-policy.js'
import type { DistillJobView } from '../distill/jobs.js'
import type { PurgeResult } from '../memory/purge.js'
import type { ChatTurn } from '../distill/chunker.js'
import type { DoctorReport } from '../doctor.js'
import type { PersonaDoc } from '../../shared/console-api.js'
import type { SkillsCatalogSource } from '../memory/console/context.js'

/** webServer 服务的最小面（真实实现由宿主提供）。 */
export interface WebServerLike {
  register(route: {
    kind: 'exact' | 'prefix'
    path: string
    policy: 'open' | 'token' | 'token-write'
    /**
     * DSH 0.4 的 WebRoute.auth（默认 required）。新宿主由 webServer 在进入 handler 前
     * 统一鉴权；旧宿主忽略该字段，继续由 dispatch 里的 connection.requestRejection 兜底。
     * 两个字段同时传：新旧宿主各取所需，额外字段会被忽略。
     */
    auth?: 'required' | 'anonymous' | 'deny'
    handler: (req: IncomingMessage, res: ServerResponse) => unknown
  }): () => void
}

/**
 * 宿主 connection 服务的最小面。旧宿主（≤0.3）的 webServer 忽略 route.policy，
 * 需要插件在 handler 里调 `requestRejection` 补齐鉴权；DSH 0.4 已移除该方法，
 * 改由 webServer 按 WebRoute.auth（默认 required）统一鉴权，故这里仅保留旧接口兼容。
 */
export interface ConnectionLike {
  requestRejection?(req: IncomingMessage): number | undefined
}

/** 设置页一次读写的载荷（生效值 / 基线 / 覆盖名单 / 字段说明）。 */
export interface SettingsPayload {
  values: Record<SettingKey, SettingValue>
  baseline: Record<SettingKey, SettingValue>
  overridden: SettingKey[]
  specs: ReadonlyArray<{
    key: SettingKey
    kind: 'int' | 'bool'
    min?: number
    max?: number
    label: string
    hint: string
  }>
}

/** 路由需要的一切，全部用 accessor 传进来——避免和 index.ts 循环引用。 */
export interface MemoriesApiDeps {
  readonly config: SharedConfig
  readonly barrier: RestoreBarrier
  readonly workspaceId: string
  readonly deviceId: string
  db(): SqlDriver | undefined
  snapshots(): SnapshotEngine | undefined
  restore(): RestoreEngine | undefined
  /**
   * 宿主 connection 服务（可选）。旧宿主上由 dispatch 调 requestRejection 兜底；
   * 0.4 没有该方法，改由宿主按 WebRoute.auth 在进入 handler 前拦截。
   */
  readonly connection?: ConnectionLike
  /** 手动保存：走 SnapshotEngine.snapshot('manual')。 */
  saveNow(): Promise<{
    snapshotId: string
    commit?: string
  }>
  /** doctor 自检：检查 Node/Git/身份/仓库/快照/CRLF/时钟/权限，返回结构化报告。 */
  doctor?(): Promise<DoctorReport>
  /** 读设置页的四个可改项：生效值 + 配置文件基线 + 哪些被覆盖过。 */
  readSettings?(): SettingsPayload
  /** 写设置（`null` = 恢复默认）。先落盘再改内存，失败整批拒绝。 */
  updateSettings?(patch: Partial<Record<SettingKey, SettingValue | null>>): SettingsPayload
  importMemories(input: {
    agentId: string
    format: 'auto' | 'json' | 'markdown'
    content: string
  }): Promise<{ parsed: number; written: number; quarantined: number }>
  /** 洗白 = 重新开一个版本（详见 resolveQuarantine 的注释）。 */
  reopenQuarantine?(input: {
    quarantineId: string
    agentId: string
    text: string
    kind: string
    subjectKey: string
    emotion: EmotionAttribution | null
  }): Promise<void>
  /** 隔离区「批准放行」：改状态 + 写 journal（跨设备漫游）。归属校验在 PoisonGuard 内做。 */
  approveQuarantine?(input: { quarantineId: string; agentId: string; by: string }): Promise<void>
  /** 隔离区「彻底销毁」：改状态 + 写 journal（跨设备漫游）。归属校验在 PoisonGuard 内做。 */
  destroyQuarantine?(input: { quarantineId: string; agentId: string; by: string }): Promise<void>
  /** 忘记一条记忆：关闭活跃版本并置 status='forgotten'（写 journal，可跨设备漫游）。 */
  forgetMemory?(input: { entityId: string; agentId: string }): Promise<{ forgotten: boolean; exists: boolean }>
  /** 修改一条记忆的正文：开新版本，旧版本进时间树（写 journal）。 */
  editMemory?(input: { entityId: string; agentId: string; text: string }): Promise<{ versionId: string }>
  /** 删除一条踩坑记录（物理删除 + 审计，不写 journal）。 */
  deletePitfall?(input: { pitfallId: string; agentId: string }): Promise<{ deleted: boolean }>
  /** 情感纠错：改版本的情感标注，写 version.emotion journal 可跨设备漫游（P1-E）。 */
  fixEmotion?(input: {
    versionId: string
    label: string
    subject?: string | null
    trigger?: string | null
    intensity?: number | null
    agentId?: string
  }): Promise<{ versionId: string; changed: boolean }>
  /**
   * 设置人格内容（名字/年龄/特质/基线哈希），写 persona.update journal 可跨设备漫游。
   *
   * v0.4 之前 writePersona 直接写 persona_state 不写 journal，人格内容靠 persona/*.json
   * 快照回灌，两台设备并发改人格会 Last-Write-Wins（评价三实测）。改成 journal 事件后，
   * 人格也按 lc 因果排序重放，两边的编辑按序收敛。
   */
  setPersona?(input: {
    agentId: string
    name: string
    age: number
    traits: Record<string, number>
    baselineHash: string
    ruleCards: string[]
  }): Promise<PersonaDoc>
  /** 踩坑库（四段式观察 → 规则），「规则与人格」视图的升格入口。 */
  pitfalls?(): PitfallStore | undefined
  /**
   * 技能注册表（带 journal 的那一个）。
   *
   * 为什么必须由宿主注入而不是路由里自己 new：只有带 journal 的实例才会把
   * `skill.bind` 写进事件日志，技能变更才能在不打快照的情况下也跟着漫游。
   */
  skills?(): SkillRegistry | undefined
  /**
   * 宿主已安装技能库（只读目录，不是本插件的绑定表）。
   * 缺失时 GET /skills 仍返回绑定，只是 catalog.available=false。
   */
  skillsCatalog?(): SkillsCatalogSource | undefined
  /**
   * 用户画像仓库（带 journal 的那一个）。
   *
   * 和 skills 同理：只有带 journal 的实例才写得进事件日志，
   * 画像才能在不打快照的情况下也随 journal 漫游。
   */
  userProfile?(): UserProfileStore | undefined
  /**
   * 会话 → 人格 绑定表（带 journal 的那一个）。
   *
   * 控制台用它做两件事：①把下拉框里的"人格"和底层 agent_id 对齐（换会话不换人）；
   * ②显示"这个 Agent 由几个会话共用"——这是验证继承是否真的在工作的唯一可见证据。
   */
  identity?(): PersonaIdentityStore | undefined
  /**
   * 会话策略（无痕 + 归档策略）。
   *
   * 必须由宿主注入同一实例：URL 写入策略、宿主在写入前读策略，
   * 两边若不是同一个 store，就会出现"UI 显示无痕、实际还在写记忆"。
   */
  policies?(): SessionPolicyStore | undefined
  /** 非致命告警出口（无痕补删之类"收拾残局"的动静，写不进日志也不该拦住请求）。 */
  onWarn?(message: string): void
  /**
   * 重建所有 Agent 的系统提示词缓存。画像/技能/规则等写入会改变注入内容，
   * 路由在非 GET 请求完成后调用它，避免会话继续看到旧画像。可选，便于旧装配与单测。
   */
  refreshPrompts?(): void
  /** 会话列表（控制台选会话用；读不到就返回空，不影响其它视图）。 */
  sessions?(): readonly { sessionId: string; title: string }[]
  /** 启动一次提炼：立即返回 jobId，进度靠轮询。 */
  distill?(input: { sessionId: string; mode: 'incremental' | 'deep' }): { jobId: string }
  /** 按 jobId 查进度；`sessionId` 用于查"该会话最近一次任务"。 */
  distillJob?(input: { jobId?: string; sessionId?: string }): DistillJobView | undefined
  /** 彻底销毁（库 + journal 物理抹除）。 */
  purge?(input: { agentId: string; sessionId?: string }): Promise<PurgeResult>
  /** 读会话全文（提炼用），拿不到返回空数组。 */
  sessionTurns?(sessionId: string): Promise<ChatTurn[]>
}

/** 一次 HTTP 请求经 router 解析后的上下文，按域分发给 handler。 */
export interface RequestContext {
  readonly req: IncomingMessage
  readonly res: ServerResponse
  readonly deps: MemoriesApiDeps
  readonly url: URL
  readonly path: string
  readonly method: string
}

/** 一条 (method, path) 路由定义：handler 的异常统一由 router 映射。 */
export interface RouteDefinition {
  readonly method: string
  readonly path: string
  readonly handle: (ctx: RequestContext) => void | Promise<void>
}
