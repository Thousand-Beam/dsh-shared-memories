/**
 * dsh-shared-memories — 人格读写与规则卡片（GET/POST /persona）
 * ---------------------------------------------------------------------------
 * HTTP 层只做请求解析、可写屏障与响应；校验与落库在 memory/console/persona.ts。
 */

import { readPersona, writePersona } from '../../memory/console/persona.js'
import { consoleContext } from '../console-context.js'
import type { RequestContext, RouteDefinition } from '../deps.js'
import { ok, readJson, sendJson } from '../respond.js'

function handleReadPersona({ res, deps, url }: RequestContext): void {
  const rawAgentId = url.searchParams.get('agentId') ?? 'default'
  return sendJson(res, 200, ok(readPersona(consoleContext(deps), rawAgentId)))
}

async function handleWritePersona({ req, res, deps }: RequestContext): Promise<void> {
  const body = await readJson(req)
  deps.barrier.assertWritable('persona-edit')
  return sendJson(res, 200, ok(await writePersona(consoleContext(deps), body)))
}

const personaRoutes: RouteDefinition[] = [
  { method: 'GET', path: '/persona', handle: handleReadPersona },
  { method: 'POST', path: '/persona', handle: handleWritePersona },
]

export { personaRoutes }
