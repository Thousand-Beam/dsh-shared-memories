/**
 * dsh-shared-memories — 会话策略、会话列表与无痕清单（/session-policy、/sessions、/session-policies）
 * ---------------------------------------------------------------------------
 * HTTP 层只做请求解析、可写屏障与响应；策略读写与无痕补删在 memory/console/session.ts。
 */

import { ConsoleError } from '../../memory/console/errors.js'
import {
  listEphemeralSessions,
  listSessions,
  readSessionPolicy,
  writeSessionPolicy,
} from '../../memory/console/session.js'
import { consoleContext } from '../console-context.js'
import type { RequestContext, RouteDefinition } from '../deps.js'
import { ok, readJson, reqStr, sendJson, str } from '../respond.js'

function handleReadSessionPolicy({ res, deps, url }: RequestContext): void {
  if (!deps.policies?.()) {
    throw new ConsoleError('policies-unavailable', '会话策略尚未就绪', 503)
  }
  const sessionId = url.searchParams.get('sessionId') ?? ''
  if (sessionId === '') throw new ConsoleError('missing-session', '缺少 sessionId')
  const agentId = url.searchParams.get('agentId') ?? ''
  return sendJson(res, 200, ok(readSessionPolicy(consoleContext(deps), sessionId, agentId)))
}

async function handleWriteSessionPolicy({ req, res, deps }: RequestContext): Promise<void> {
  if (!deps.policies?.()) {
    throw new ConsoleError('policies-unavailable', '会话策略尚未就绪', 503)
  }
  const body = await readJson(req)
  const sessionId = reqStr(body, 'sessionId')
  deps.barrier.assertWritable('session-policy')
  const policy = writeSessionPolicy(consoleContext(deps), {
    sessionId,
    ephemeral: body.ephemeral,
    archiveMode: body.archiveMode,
    agentId: str(body.agentId),
  })
  return sendJson(res, 200, ok(policy))
}

function handleListSessions({ res, deps }: RequestContext): void {
  return sendJson(res, 200, ok({ items: listSessions(consoleContext(deps)) }))
}

/**
 * 批量无痕清单：侧栏每一行都要判断"我是不是无痕"，逐行查询会打爆接口。
 * 只返回 id，不返回策略细节——徽标只需要知道"在不在这个集合里"。
 */
function handleEphemeralSessions({ res, deps }: RequestContext): void {
  if (!deps.policies?.()) {
    throw new ConsoleError('policies-unavailable', '会话策略尚未就绪', 503)
  }
  return sendJson(res, 200, ok(listEphemeralSessions(consoleContext(deps))))
}

const sessionRoutes: RouteDefinition[] = [
  { method: 'GET', path: '/session-policy', handle: handleReadSessionPolicy },
  { method: 'POST', path: '/session-policy', handle: handleWriteSessionPolicy },
  { method: 'GET', path: '/sessions', handle: handleListSessions },
  { method: 'GET', path: '/session-policies', handle: handleEphemeralSessions },
]

export { sessionRoutes }
