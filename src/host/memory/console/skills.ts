/**
 * dsh-shared-memories — 控制台技能挂载领域服务
 * ---------------------------------------------------------------------------
 * 读侧返回脱敏后的绑定 DTO（不含 config 具体内容）；写侧支持 bind/unbind/toggle。
 * 无 registry 时退回到直接读写 skill_binding 表，保证旧装配与测试可用。
 */

import type {
  InstalledSkillDto,
  SkillsBundle,
  SkillsCatalogDto,
  SkillsViewDto,
  SkillBindingDto,
} from '../../../shared/console-api.js'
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

/** 把宿主 list() 的摘要归一化成浏览器可用的最小 DTO（拒收非字符串/无 id 的脏条目）。 */
export function normalizeInstalledSkills(input: unknown): InstalledSkillDto[] {
  if (!Array.isArray(input)) return []
  const byId = new Map<string, InstalledSkillDto>()
  for (const raw of input) {
    const rec = plainObject(raw)
    if (!rec) continue
    const skillId = normalizeSkillId(rec.name) || normalizeSkillId(rec.skillId)
    if (!skillId) continue
    const invocation = plainObject(rec.invocation) ?? {}
    const text = (value: unknown, limit: number): string =>
      typeof value === 'string' ? value.trim().slice(0, limit) : ''
    byId.set(skillId, {
      skillId,
      description: text(rec.description, 800),
      source: text(rec.source, 64),
      whenToUse: text(rec.whenToUse, 800),
      modelInvocable: invocation.modelInvocable !== false,
      userInvocable: invocation.userInvocable !== false,
    })
  }
  return [...byId.values()].sort((a, b) => (a.skillId < b.skillId ? -1 : a.skillId > b.skillId ? 1 : 0))
}

/**
 * 读宿主已安装技能库。服务缺失或 provider 报错都降级为 `available:false`——
 * 绑定表照常展示/启停，不能因为读不到目录就让整个「规则与人格」页打不开。
 */
export async function readInstalledSkills(ctx: ConsoleContext): Promise<SkillsCatalogDto> {
  const source = ctx.skillsCatalog?.()
  if (!source || typeof source.list !== 'function') return { available: false, items: [] }
  try {
    const cwd = (ctx.workspaceRoot ?? '').trim() || process.cwd()
    return { available: true, items: normalizeInstalledSkills(await source.list({ cwd })) }
  } catch (error) {
    ctx.onWarn?.(
      `读取已安装技能库失败：${error instanceof Error ? error.message : String(error)}`,
    )
    return { available: false, items: [] }
  }
}

/** GET /skills：绑定 + 已安装目录一次取齐，前端不用拼两个接口。 */
export async function readSkillsView(ctx: ConsoleContext, rawAgentId: string): Promise<SkillsViewDto> {
  const [bundle, catalog] = await Promise.all([
    Promise.resolve(readSkills(ctx, rawAgentId)),
    readInstalledSkills(ctx),
  ])
  return { ...bundle, catalog }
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
