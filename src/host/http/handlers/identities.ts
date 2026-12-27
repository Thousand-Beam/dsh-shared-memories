/**
 * dsh-shared-memories — 会话→人格绑定总览与改绑（GET/POST /identity）
 * ---------------------------------------------------------------------------
 * HTTP 层只做请求解析、可写屏障与响应；绑定读写与校验在 memory/console/identities.ts。
 */

import { readIdentities, writeIdentity } from '../../memory/console/identities.js'
import { consoleContext } from '../console-context.js'
import type { RequestContext, RouteDefinition } from '../deps.js'
import { ok, readJson, reqStr, sendJson, str } from '../respond.js'

function handleReadIdentities({ res, deps }: RequestContext): void {
  return sendJson(res, 200, ok(readIdentities(consoleContext(deps))))
}

async function handleWriteIdentity({ req, res, deps }: RequestContext): Promise<void> {
  const body = await readJson(req)
  deps.barrier.assertWritable('identity-edit')
  const result = await writeIdentity(consoleContext(deps), {
    agentId: reqStr(body, 'agentId'),
    action: str(body.action),
    personaId: str(body.personaId),
  })
  return sendJson(res, 200, ok(result))
}

const identitiesRoutes: RouteDefinition[] = [
  { method: 'GET', path: '/identity', handle: handleReadIdentities },
  { method: 'POST', path: '/identity', handle: handleWriteIdentity },
]

export { identitiesRoutes }
