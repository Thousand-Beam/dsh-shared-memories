/**
 * dsh-shared-memories — 技能绑定（GET/POST /skills）
 * ---------------------------------------------------------------------------
 * HTTP 层只做请求解析、可写屏障与响应；绑定读写与校验在 memory/console/skills.ts。
 */

import { readSkillsView, writeSkills } from '../../memory/console/skills.js'
import { consoleContext } from '../console-context.js'
import type { RequestContext, RouteDefinition } from '../deps.js'
import { ok, readJson, sendJson, str } from '../respond.js'

async function handleReadSkills({ res, deps, url }: RequestContext): Promise<void> {
  const agentId = url.searchParams.get('agentId') ?? 'default'
  return sendJson(res, 200, ok(await readSkillsView(consoleContext(deps), agentId)))
}

async function handleWriteSkills({ req, res, deps }: RequestContext): Promise<void> {
  const body = await readJson(req)
  deps.barrier.assertWritable('skill-edit')
  const bundle = await writeSkills(consoleContext(deps), {
    agentId: str(body.agentId),
    action: str(body.action),
    skillId: str(body.skillId),
    version: str(body.version),
    enabled: body.enabled,
    config: body.config,
  })
  return sendJson(res, 200, ok(bundle))
}

const skillsRoutes: RouteDefinition[] = [
  { method: 'GET', path: '/skills', handle: handleReadSkills },
  { method: 'POST', path: '/skills', handle: handleWriteSkills },
]

export { skillsRoutes }
