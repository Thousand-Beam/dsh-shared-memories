/**
 * dsh-shared-memories — 规则与踩坑（/rules、/rules/promote、/rules/confirm、/rules/reject、/rules/delete）
 * ---------------------------------------------------------------------------
 * HTTP 层只做请求解析、可写屏障与响应；映射与升格编排在 memory/console/rules.ts。
 */

import { ConsoleError } from '../../memory/console/errors.js'
import {
  confirmRule,
  deleteRule,
  promoteRule,
  readRules,
  rejectRule,
} from '../../memory/console/rules.js'
import { consoleContext } from '../console-context.js'
import type { RequestContext, RouteDefinition } from '../deps.js'
import { ok, readJson, reqStr, sendJson, str } from '../respond.js'

function handleReadRules({ res, deps, url }: RequestContext): void {
  const agentId = url.searchParams.get('agentId') ?? 'default'
  return sendJson(res, 200, ok(readRules(consoleContext(deps), agentId)))
}

async function handlePromoteRule({ req, res, deps }: RequestContext): Promise<void> {
  const body = await readJson(req)
  if (!deps.pitfalls?.()) {
    throw new ConsoleError('pitfalls-unavailable', '踩坑库尚未就绪', 503)
  }
  const request = promoteRule(consoleContext(deps), {
    agentId: str(body.agentId) ?? '',
    pitfallId: reqStr(body, 'pitfallId'),
    to: str(body.to),
    lesson: str(body.lesson),
    pattern: str(body.pattern),
    rule: str(body.rule),
  })
  return sendJson(res, 200, ok(request))
}

async function handleConfirmRule({ req, res, deps }: RequestContext): Promise<void> {
  const body = await readJson(req)
  if (!deps.pitfalls?.()) {
    throw new ConsoleError('pitfalls-unavailable', '踩坑库尚未就绪', 503)
  }
  deps.barrier.assertWritable('rules-confirm')
  const row = await confirmRule(consoleContext(deps), {
    requestId: reqStr(body, 'requestId'),
    by: str(body.by) ?? 'user',
    agentId: str(body.agentId) ?? '',
  })
  return sendJson(res, 200, ok(row))
}

async function handleRejectRule({ req, res, deps }: RequestContext): Promise<void> {
  const body = await readJson(req)
  if (!deps.pitfalls?.()) {
    throw new ConsoleError('pitfalls-unavailable', '踩坑库尚未就绪', 503)
  }
  const requestId = reqStr(body, 'requestId')
  rejectRule(consoleContext(deps), requestId)
  return sendJson(res, 200, ok({ rejected: true }))
}

async function handleDeleteRule({ req, res, deps }: RequestContext): Promise<void> {
  const body = await readJson(req)
  if (!deps.deletePitfall) {
    throw new ConsoleError('delete-unavailable', '踩坑删除服务尚未就绪', 503)
  }
  deps.barrier.assertWritable('rules-delete')
  const result = await deleteRule(consoleContext(deps), {
    pitfallId: reqStr(body, 'pitfallId'),
    agentId: str(body.agentId) ?? 'default',
  })
  return sendJson(res, 200, ok(result))
}

const rulesRoutes: RouteDefinition[] = [
  { method: 'GET', path: '/rules', handle: handleReadRules },
  { method: 'POST', path: '/rules/promote', handle: handlePromoteRule },
  { method: 'POST', path: '/rules/confirm', handle: handleConfirmRule },
  { method: 'POST', path: '/rules/reject', handle: handleRejectRule },
  { method: 'POST', path: '/rules/delete', handle: handleDeleteRule },
]

export { rulesRoutes }
