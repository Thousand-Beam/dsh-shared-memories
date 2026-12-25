/**
 * dsh-shared-memories — 规则与踩坑（/rules、/rules/promote、/rules/confirm、/rules/reject、/rules/delete）
 */

import type { PitfallRow, PromotionRequest } from '../../memory/pitfall.js'
import type { PromotionPreview, RuleItem, RulesBundle, RuleStage } from '../../../shared/console-api.js'
import type { MemoriesApiDeps, RequestContext, RouteDefinition } from '../deps.js'
import { ApiError } from '../errors.js'
import { ok, readJson, reqStr, sendJson, str } from '../respond.js'
import { scopeOf } from '../scope.js'

/** 规则视图：已收敛的踩坑链 + 待人工确认的升格请求（转成前端 DTO）。 */
function readRules(deps: MemoriesApiDeps, url: URL): RulesBundle {
  const agentId = url.searchParams.get('agentId') ?? 'default'
  const store = deps.pitfalls?.()
  if (!store) return { items: [], pending: [] }
  try {
    const scope = scopeOf(deps, agentId)
    return {
      items: store.list(scope, 100).map(toRuleItem),
      pending: store.pending().map(toPromotionPreview),
    }
  } catch {
    return { items: [], pending: [] }
  }
}

function toRuleItem(row: PitfallRow): RuleItem {
  return {
    pitfallId: row.pitfall_id,
    observation: row.observation,
    lesson: row.lesson,
    pattern: row.pattern,
    rule: row.rule,
    stage: row.stage,
    confirmed: row.confirmed === 1,
    occurrences: row.occurrences,
    updatedAt: row.updated_at,
  }
}

function toPromotionPreview(request: PromotionRequest): PromotionPreview {
  return {
    requestId: request.requestId,
    pitfallId: request.pitfallId,
    to: request.to,
    preview: request.preview,
    expiresAt: request.expiresAt,
  }
}

function handleReadRules({ res, deps, url }: RequestContext): void {
  return sendJson(res, 200, ok(readRules(deps, url)))
}

async function handlePromoteRule({ req, res, deps }: RequestContext): Promise<void> {
  const body = await readJson(req)
  const store = deps.pitfalls?.()
  if (!store) throw new ApiError('pitfalls-unavailable', '踩坑库尚未就绪', 503)
  const scope = scopeOf(deps, str(body.agentId) ?? '')
  const request = store.requestPromotion({
    scope,
    pitfallId: reqStr(body, 'pitfallId'),
    to: (str(body.to) ?? 'pattern') as RuleStage,
    patch: {
      lesson: str(body.lesson),
      pattern: str(body.pattern),
      rule: str(body.rule),
    },
  })
  return sendJson(res, 200, ok(request))
}

async function handleConfirmRule({ req, res, deps }: RequestContext): Promise<void> {
  const body = await readJson(req)
  const store = deps.pitfalls?.()
  if (!store) throw new ApiError('pitfalls-unavailable', '踩坑库尚未就绪', 503)
  deps.barrier.assertWritable('rules-confirm')
  const by = str(body.by) ?? 'user'
  const row = await store.confirm(reqStr(body, 'requestId'), by, scopeOf(deps, str(body.agentId) ?? ''))
  return sendJson(res, 200, ok(row))
}

async function handleRejectRule({ req, res, deps }: RequestContext): Promise<void> {
  const body = await readJson(req)
  const store = deps.pitfalls?.()
  if (!store) throw new ApiError('pitfalls-unavailable', '踩坑库尚未就绪', 503)
  store.reject(reqStr(body, 'requestId'))
  return sendJson(res, 200, ok({ rejected: true }))
}

async function handleDeleteRule({ req, res, deps }: RequestContext): Promise<void> {
  const body = await readJson(req)
  const del = deps.deletePitfall
  if (!del) throw new ApiError('delete-unavailable', '踩坑删除服务尚未就绪', 503)
  deps.barrier.assertWritable('rules-delete')
  const result = await del({
    pitfallId: reqStr(body, 'pitfallId'),
    agentId: str(body.agentId) ?? 'default',
  })
  // 物理删除是幂等语义：重复删返回 {deleted:false} 而非报错——物理删掉后行已
  // 不存在，无法（也不应）区分「从未存在」和「已删除」，与 /memory/forget 的
  // 软删（status 字段可区分）不同。调用方靠 deleted:false 即可知道「没删到」。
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
