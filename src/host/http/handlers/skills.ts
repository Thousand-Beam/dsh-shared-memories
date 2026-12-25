/**
 * dsh-shared-memories — 技能绑定（GET/POST /skills）
 */

import { isSafeScopeToken } from '../../../shared/scope.js'
import { normalizeSkillId, normalizeSkillVersion, type SkillBinding } from '../../../shared/skills.js'
import { SkillRegistry, readSkillBindings } from '../../memory/skill-registry.js'
import type { SkillBindingDto, SkillsBundle } from '../../../shared/console-api.js'
import type { MemoriesApiDeps, RequestContext, RouteDefinition } from '../deps.js'
import { ApiError } from '../errors.js'
import { ok, readJson, sendJson, str } from '../respond.js'
import { scopeOf } from '../scope.js'

function readSkills(deps: MemoriesApiDeps, url: URL): SkillsBundle {
  const agentId = url.searchParams.get('agentId') ?? 'default'
  const db = deps.db()
  const empty: SkillsBundle = { agentId, workspaceId: deps.workspaceId, items: [] }
  if (!db) return empty
  const scope = scopeOf(deps, agentId)
  return { agentId, workspaceId: deps.workspaceId, items: toSkillDtos(readSkillBindings(db, scope)) }
}

/** 内→外：剥掉 config，版本缺省补空串（DTO 里不用可选字段，前端少一个分支）。 */
function toSkillDtos(bindings: readonly SkillBinding[]): SkillBindingDto[] {
  return bindings.map((skill) => ({
    skillId: skill.skillId,
    version: skill.version ?? '',
    enabled: skill.enabled,
    grantedBy: skill.grantedBy ?? 'user',
    updatedAt: skill.updatedAt ?? 0,
  }))
}

/**
 * 改技能绑定：`action = 'bind' | 'unbind' | 'toggle'`。
 *
 * 三种动作共用一条路由，因为它们都只动 `agent_skill` 的一行或几行，且都要过
 * `assertWritable`（恢复中禁止写）。skillId 在入口就规范化，非法 id 直接 400 ——
 * 技能名是要进 System Prompt 的，不能让它变成提示词注入的入口。
 */
async function writeSkills(deps: MemoriesApiDeps, body: Record<string, unknown>): Promise<SkillsBundle> {
  const db = deps.db()
  if (!db) throw new ApiError('db-unavailable', '记忆库尚未就绪', 503)
  const agentId = str(body.agentId) ?? 'default'
  // V62-02：agentId 入口校验。此前脏 id（../../bin/sh）会流进 registry.bind 的
  // assertScope，而 bind 是 async 未 await 的 floating promise → unhandled rejection
  // → DSH 宿主进程级 fatal。这里在同步入口先拦住，400 而非进程退出。
  if (!isSafeScopeToken(agentId)) {
    throw new ApiError('invalid-agent-id', '会话 id 只能是字母、数字与 ._:- 组合', 400)
  }
  const scope = scopeOf(deps, agentId)
  const registry =
    deps.skills?.() ??
    new SkillRegistry({
      db,
      onWarn: () => {
        /* 写日志失败不该拦住用户的编辑 */
      },
    })
  const action = str(body.action) ?? 'bind'
  // D-16：action 只接受 bind/unbind/toggle，非法值（如 "nuke"）此前静默按 bind 执行。
  if (action !== 'bind' && action !== 'unbind' && action !== 'toggle') {
    throw new ApiError('bad-skill-action', '技能操作只能是 bind、unbind 或 toggle', 400)
  }
  const skillId = normalizeSkillId(str(body.skillId))
  if (skillId === '') {
    throw new ApiError('bad-skill-id', '技能 id 只能是 1-64 位的字母、数字、点、下划线或连字符', 400)
  }
  if (action === 'unbind') {
    await registry.unbind(scope, skillId)
  } else if (action === 'toggle') {
    const enabled = body.enabled !== false
    await registry.setEnabled(scope, skillId, enabled)
  } else {
    await registry.bind(scope, {
      skillId,
      version: normalizeSkillVersion(str(body.version)),
      enabled: body.enabled !== false,
      config: plainObject(body.config),
    })
  }
  return {
    agentId,
    workspaceId: deps.workspaceId,
    // V62-02：await 之后再读，items 才是 bind 完成后的真实状态（此前 200 返回陈旧空列表）。
    items: toSkillDtos(readSkillBindings(db, scope)),
  }
}

/** 只接受纯对象当技能参数；`null`/数组/字符串一律当没传。 */
function plainObject(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  return value as Record<string, unknown>
}

function handleReadSkills({ res, deps, url }: RequestContext): void {
  return sendJson(res, 200, ok(readSkills(deps, url)))
}

async function handleWriteSkills({ req, res, deps }: RequestContext): Promise<void> {
  const body = await readJson(req)
  deps.barrier.assertWritable('skill-edit')
  return sendJson(res, 200, ok(await writeSkills(deps, body)))
}

const skillsRoutes: RouteDefinition[] = [
  { method: 'GET', path: '/skills', handle: handleReadSkills },
  { method: 'POST', path: '/skills', handle: handleWriteSkills },
]

export { skillsRoutes }
