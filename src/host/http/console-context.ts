/**
 * dsh-shared-memories — HTTP → 控制台领域层的唯一适配点
 * ---------------------------------------------------------------------------
 * handlers 不再直接触碰 deps.db()：这里把 MemoriesApiDeps「求值」成领域上下文
 * （ConsoleContext），SQL 与业务编排全部留在 host/memory/console/**。
 * 回调统一 bind(deps)，兼容以 this 访问依赖的测试装配。
 */

import type { ConsoleContext } from '../memory/console/context.js'
import type { MemoriesApiDeps } from './deps.js'

export function consoleContext(deps: MemoriesApiDeps): ConsoleContext {
  return {
    db: deps.db(),
    workspaceId: deps.workspaceId,
    deviceId: deps.deviceId,
    allowGlobalSearch: deps.config.isolation.allowGlobalSearch,
    globalSearchTtlMs: deps.config.isolation.globalSearchTtlMs,
    snapshotKeep: deps.config.snapshot.keep,
    setPersona: deps.setPersona?.bind(deps),
    reopenQuarantine: deps.reopenQuarantine?.bind(deps),
    approveQuarantine: deps.approveQuarantine?.bind(deps),
    destroyQuarantine: deps.destroyQuarantine?.bind(deps),
    forgetMemory: deps.forgetMemory?.bind(deps),
    editMemory: deps.editMemory?.bind(deps),
    deletePitfall: deps.deletePitfall?.bind(deps),
    fixEmotion: deps.fixEmotion?.bind(deps),
    pitfalls: deps.pitfalls?.bind(deps),
    skills: deps.skills?.bind(deps),
    skillsCatalog: deps.skillsCatalog?.bind(deps),
    // 旧装配/单测桩可能只带 snapshot 与 isolation，不该因为新增字段整页 500。
    workspaceRoot: deps.config.repo?.workspaceRoot ?? '',
    userProfile: deps.userProfile?.bind(deps),
    identity: deps.identity?.bind(deps),
    policies: deps.policies?.bind(deps),
    onWarn: deps.onWarn?.bind(deps),
    purge: deps.purge?.bind(deps),
    sessions: deps.sessions?.bind(deps),
  }
}
