/**
 * dsh-shared-memories — 控制台踩坑规则映射与升格编排
 * ---------------------------------------------------------------------------
 * 存储层是 snake_case、confirmed 是 0|1；这里统一映射成前端契约的 camelCase 与
 * boolean。升格请求由 PitfallStore 持有 TTL 与预览，本模块只负责作用域绑定。
 */

import type {
  PromotionPreview,
  RuleItem,
  RulesBundle,
  RuleStage,
} from '../../../shared/console-api.js'
import type { PitfallRow, PromotionRequest } from '../pitfall.js'
import type { ConsoleContext } from './context.js'
import { ConsoleError } from './errors.js'
import { scopeOf } from './scope.js'

export function toRuleItem(row: PitfallRow): RuleItem {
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

export function toPromotionPreview(request: PromotionRequest): PromotionPreview {
  return {
    requestId: request.requestId,
    pitfallId: request.pitfallId,
    to: request.to,
    preview: request.preview,
    expiresAt: request.expiresAt,
  }
}

export function readRules(ctx: ConsoleContext, rawAgentId: string): RulesBundle {
  const store = ctx.pitfalls?.()
  if (!store) return { items: [], pending: [] }
  try {
    const scope = scopeOf(ctx.db, ctx.workspaceId, ctx.deviceId, rawAgentId)
    return {
      items: store.list(scope, 100).map(toRuleItem),
      pending: store.pending().map(toPromotionPreview),
    }
  } catch {
    return { items: [], pending: [] }
  }
}

function requirePitfalls(ctx: ConsoleContext) {
  const store = ctx.pitfalls?.()
  if (!store) throw new ConsoleError('pitfalls-unavailable', '踩坑库尚未就绪', 503)
  return store
}

export interface PromoteRuleInput {
  agentId?: string | undefined
  pitfallId: string
  to?: string | undefined
  lesson?: string | undefined
  pattern?: string | undefined
  rule?: string | undefined
}

export function promoteRule(ctx: ConsoleContext, input: PromoteRuleInput): PromotionRequest {
  const store = requirePitfalls(ctx)
  const scope = scopeOf(ctx.db, ctx.workspaceId, ctx.deviceId, input.agentId ?? '')
  return store.requestPromotion({
    scope,
    pitfallId: input.pitfallId,
    to: (input.to ?? 'pattern') as RuleStage,
    patch: {
      lesson: input.lesson,
      pattern: input.pattern,
      rule: input.rule,
    },
  })
}

export interface ConfirmRuleInput {
  requestId: string
  by: string
  agentId?: string | undefined
}

export async function confirmRule(
  ctx: ConsoleContext,
  input: ConfirmRuleInput,
): Promise<RuleItem> {
  const store = requirePitfalls(ctx)
  const scope = scopeOf(ctx.db, ctx.workspaceId, ctx.deviceId, input.agentId ?? '')
  const row = await store.confirm(input.requestId, input.by, scope)
  return toRuleItem(row)
}

export function rejectRule(ctx: ConsoleContext, requestId: string): void {
  const store = requirePitfalls(ctx)
  store.reject(requestId)
}

export interface DeleteRuleInput {
  pitfallId: string
  agentId: string
}

export async function deleteRule(
  ctx: ConsoleContext,
  input: DeleteRuleInput,
): Promise<{ deleted: boolean }> {
  const del = ctx.deletePitfall
  if (!del) throw new ConsoleError('delete-unavailable', '踩坑删除服务尚未就绪', 503)
  return del(input)
}
