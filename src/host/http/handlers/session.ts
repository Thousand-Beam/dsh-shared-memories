/**
 * dsh-shared-memories — 会话策略、会话列表与无痕清单（/session-policy、/sessions、/session-policies）
 */

import { isSafeScopeToken } from '../../../shared/scope.js'
import { forgetSessionTraces } from '../../memory/session-policy.js'
import type { ArchiveMode } from '../../../shared/session-policy.js'
import { isArchiveMode, normalizePolicyInput, toPolicyDto } from '../../../shared/session-policy.js'
import type { RequestContext, RouteDefinition } from '../deps.js'
import { ApiError } from '../errors.js'
import { ok, readJson, reqStr, sendJson, str } from '../respond.js'

function handleReadSessionPolicy({ res, deps, url }: RequestContext): void {
  const store = deps.policies?.()
  if (!store) throw new ApiError('policies-unavailable', '会话策略尚未就绪', 503)
  const sessionId = url.searchParams.get('sessionId') ?? ''
  if (sessionId === '') throw new ApiError('missing-session', '缺少 sessionId')
  const policy = store.get(sessionId, deps.workspaceId, url.searchParams.get('agentId') ?? '')
  return sendJson(res, 200, ok(toPolicyDto(policy)))
}

async function handleWriteSessionPolicy({ req, res, deps }: RequestContext): Promise<void> {
  const store = deps.policies?.()
  if (!store) throw new ApiError('policies-unavailable', '会话策略尚未就绪', 503)
  const body = await readJson(req)
  const sessionId = reqStr(body, 'sessionId')
  deps.barrier.assertWritable('session-policy')
  const input = normalizePolicyInput({
    ephemeral: body.ephemeral === true ? true : body.ephemeral === false ? false : undefined,
    ...(isArchiveMode(body.archiveMode) ? { archiveMode: body.archiveMode as ArchiveMode } : {}),
  })
  const policyAgentId = str(body.agentId) ?? ''
  // V62-21：脏 agentId 与 /persona /skills /identity 同规则；缺省 '' 表示跨 agent，合法。
  if (policyAgentId !== '' && !isSafeScopeToken(policyAgentId)) {
    throw new ApiError('invalid-agent-id', 'agentId 含非法字符，拒绝写入', 400)
  }
  const policy = store.set(sessionId, deps.workspaceId, input, policyAgentId)
  // 无痕是"创建时就定"的，而宿主先发 agent/created、后把 sessionId 交回客户端，
  // 中间那一瞬已经登记过人格。这里补删，让"无痕"在库里真的是零痕迹。
  if (policy.ephemeral) {
    const db = deps.db()
    const removed = db === undefined ? 0 : forgetSessionTraces(db, deps.workspaceId, sessionId)
    if (removed > 0) {
      deps.onWarn?.(`无痕会话 ${sessionId} 创建时残留的 ${removed} 行登记已清除`)
    }
  }
  return sendJson(res, 200, ok(toPolicyDto(policy)))
}

function handleListSessions({ res, deps }: RequestContext): void {
  return sendJson(res, 200, ok({ items: deps.sessions?.() ?? [] }))
}

/**
 * 批量无痕清单：侧栏每一行都要判断"我是不是无痕"，逐行查询会打爆接口。
 * 只返回 id，不返回策略细节——徽标只需要知道"在不在这个集合里"。
 */
function handleEphemeralSessions({ res, deps }: RequestContext): void {
  const store = deps.policies?.()
  if (!store) throw new ApiError('policies-unavailable', '会话策略尚未就绪', 503)
  return sendJson(res, 200, ok({ ephemeral: store.ephemeralSessions(deps.workspaceId) }))
}

const sessionRoutes: RouteDefinition[] = [
  { method: 'GET', path: '/session-policy', handle: handleReadSessionPolicy },
  { method: 'POST', path: '/session-policy', handle: handleWriteSessionPolicy },
  { method: 'GET', path: '/sessions', handle: handleListSessions },
  { method: 'GET', path: '/session-policies', handle: handleEphemeralSessions },
]

export { sessionRoutes }
