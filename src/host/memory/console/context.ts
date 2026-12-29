/**
 * dsh-shared-memories — 控制台领域服务的显式依赖
 * ---------------------------------------------------------------------------
 * 领域函数不 import HTTP 层：HTTP 侧的唯一适配点（host/http/console-context.ts）
 * 把 MemoriesApiDeps「求值」成这个上下文。db 与各 accessor 在构造上下文时读取
 * 一次，回调保持与 MemoriesApiDeps 同形，行为与原 handler 直接调用一致。
 */

import type { SqlDriver, EmotionAttribution } from '../../../shared/types.js'
import type { PersonaDoc } from '../../../shared/console-api.js'
import type { PitfallStore } from '../pitfall.js'
import type { SkillRegistry } from '../skill-registry.js'
import type { UserProfileStore } from '../user-profile.js'
import type { PersonaIdentityStore } from '../persona-identity.js'
import type { SessionPolicyStore } from '../session-policy.js'
import type { PurgeResult } from '../purge.js'

/** 写人格（跨设备漫游走 journal；旧装配没有 setPersona 时退回同步写库）。 */
export interface SetPersonaInput {
  agentId: string
  name: string
  age: number
  traits: Record<string, number>
  baselineHash: string
  ruleCards: string[]
}

/** 洗白：把隔离条目重新开一个记忆版本。 */
export interface ReopenQuarantineInput {
  quarantineId: string
  agentId: string
  text: string
  kind: string
  subjectKey: string
  emotion: EmotionAttribution | null
}

/** 隔离区裁决（批准/销毁）入参。 */
export interface QuarantineVerdictInput {
  quarantineId: string
  agentId: string
  by: string
}

export interface ForgetMemoryInput {
  entityId: string
  agentId: string
}

export interface EditMemoryInput {
  entityId: string
  agentId: string
  text: string
}

export interface DeletePitfallInput {
  pitfallId: string
  agentId: string
}

export interface FixEmotionInput {
  versionId: string
  label: string
  subject?: string | null
  trigger?: string | null
  intensity?: number | null
  agentId?: string
}

/**
 * 宿主技能库的最小读取面（DSH 0.4 的 `ctx.skills.list`）。
 * 只依赖 list，技能正文由宿主自己的工具按需加载；测试与预览可以注入假的实现。
 */
export interface SkillsCatalogSource {
  list?(options?: { cwd?: string }): Promise<readonly unknown[]>
}

export interface ConsoleContext {
  readonly db: SqlDriver | undefined
  readonly workspaceId: string
  readonly deviceId: string
  /** config.isolation.allowGlobalSearch：全局检索开关（服务端仍签发短期令牌并留痕）。 */
  readonly allowGlobalSearch: boolean
  /** config.isolation.globalSearchTtlMs：全局检索令牌有效期。 */
  readonly globalSearchTtlMs: number
  /** config.snapshot.keep：总览页显示的快照保留窗口。 */
  readonly snapshotKeep: number
  readonly setPersona?: (input: SetPersonaInput) => Promise<PersonaDoc>
  readonly reopenQuarantine?: (input: ReopenQuarantineInput) => Promise<void>
  readonly approveQuarantine?: (input: QuarantineVerdictInput) => Promise<void>
  readonly destroyQuarantine?: (input: QuarantineVerdictInput) => Promise<void>
  readonly forgetMemory?: (input: ForgetMemoryInput) => Promise<{ forgotten: boolean; exists: boolean }>
  readonly editMemory?: (input: EditMemoryInput) => Promise<{ versionId: string }>
  readonly deletePitfall?: (input: DeletePitfallInput) => Promise<{ deleted: boolean }>
  readonly fixEmotion?: (input: FixEmotionInput) => Promise<{ versionId: string; changed: boolean }>
  readonly pitfalls?: () => PitfallStore | undefined
  readonly skills?: () => SkillRegistry | undefined
  /** 宿主已安装技能库的查询入口（不是本插件的绑定表）。 */
  readonly skillsCatalog?: () => SkillsCatalogSource | undefined
  /** 当前工作区根目录：解析 project 级已安装技能时传给宿主。 */
  readonly workspaceRoot?: string
  readonly userProfile?: () => UserProfileStore | undefined
  readonly identity?: () => PersonaIdentityStore | undefined
  readonly policies?: () => SessionPolicyStore | undefined
  readonly onWarn?: (message: string) => void
  readonly purge?: (input: { agentId: string; sessionId?: string }) => Promise<PurgeResult>
  readonly sessions?: () => readonly { sessionId: string; title: string }[]
}
