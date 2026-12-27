/**
 * dsh-shared-memories — 控制台技能挂载领域服务
 * ---------------------------------------------------------------------------
 * 读侧返回脱敏后的绑定 DTO（不含 config 具体内容）；写侧支持 bind/unbind/toggle。
 * 无 registry 时退回到直接读写 skill_binding 表，保证旧装配与测试可用。
 */

import type { SkillsBundle, SkillBindingDto } from '../../../shared/console-api.js'
import type { SkillBinding, SkillBindInput } from '../../../shared/skills.js'
import { normalizeSkillId, normalizeSkillVersion } from '../../../shared/skills.js'
import { isSafeScopeToken } from '../../../shared/scope.js'
import { SkillRegistry, readSkillBindings } from '../skill-registry.js'
import type { ConsoleContext } from './context.js'
import { ConsoleError } from './errors.js'
import { scopeOf } from './scope.js'

export function toSkillDtos(bindings: readonly SkillBinding[]): SkillBindingDto[] {
  return bindings.map((skill) => ({
    skillId: skill.skillId,
    version: skill.version ?? '',
    enabled: skill.enabled,
    grantedBy: skill.grantedBy ?? 'user',
    updatedAt: skill.updatedAt ?? 0,
  }))
}

function plainObject(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  return value as Record<string, unknown>
}

export function readSkills(ctx: ConsoleContext, rawAgentId: string): SkillsBundle {
  const empty: SkillsBundle = { agentId: rawAgentId, workspaceId: ctx.workspaceId, items: [] }
  const db = ctx.db
  if (!db) return empty
  const scope = scopeOf(db, ctx.workspaceId, ctx.deviceId, rawAgentId)
  return {
    agentId: rawAgentId,
    workspaceId: ctx.workspaceId,
    items: toSkillDtos(readSkillBindings(db, scope)),
  }
}

export interface WriteSkillsInput {
  agentId?: string | undefined
  action?: string | undefined
  skillId?: string | undefined
  version?: string | undefined
  enabled?: unknown
  config?: unknown
}

export async function writeSkills(
  ctx: ConsoleContext,
  input: WriteSkillsInput,
): Promise<SkillsBundle> {
  const db = ctx.db
  if (!db) throw new ConsoleError('db-unavailable', '记忆库尚未就绪', 503)
  const rawAgentId = input.agentId ?? 'default'
  if (!isSafeScopeToken(rawAgentId)) {
    throw new ConsoleError('invalid-agent-id', '会话 id 只能是字母、数字与 ._:- 组合')
  }
  const scope = scopeOf(db, ctx.workspaceId, ctx.deviceId, rawAgentId)
  const registry =
    ctx.skills?.() ??
    new SkillRegistry({
      db,
      onWarn: () => {
        /* 写日志失败不该拦住用户的编辑 */
      },
    })
  const action = input.action ?? 'bind'
  if (action !== 'bind' && action !== 'unbind' && action !== 'toggle') {
    throw new ConsoleError('bad-skill-action', '技能操作只能是 bind、unbind 或 toggle')
  }
  const skillId = normalizeSkillId(input.skillId)
  if (!skillId) {
    throw new ConsoleError(
      'bad-skill-id',
      '技能 id 只能是 1-64 位的字母、数字、点、下划线或连字符',
    )
  }
  if (action === 'unbind') {
    await registry.unbind(scope, skillId)
  } else if (action === 'toggle') {
    await registry.setEnabled(scope, skillId, input.enabled !== false)
  } else {
    const binding: SkillBindInput = {
      skillId,
      version: normalizeSkillVersion(input.version),
      enabled: input.enabled !== false,
      config: plainObject(input.config),
    }
    await registry.bind(scope, binding)
  }
  return {
    agentId: rawAgentId,
    workspaceId: ctx.workspaceId,
    items: toSkillDtos(readSkillBindings(db, scope)),
  }
}
