/**
 * dsh-shared-memories — 控制台记忆列表领域服务
 * ---------------------------------------------------------------------------
 * GET /memories 的查询与过滤、全局检索令牌签发留痕，以及记忆纠错/遗忘/编辑的
 * 服务编排。HTTP 层只负责解析 query/body 与 barrier 校验。
 */

import type { MemoryCard } from '../../../shared/console-api.js'
import type { EmotionLabel } from '../../../shared/types.js'
import { isEmotionLabel } from '../../../shared/types.js'
import { topicsOf } from '../../../shared/topics.js'
import { resolvePersonaId } from '../persona-identity.js'
import { auditId } from './audit.js'
import type { ConsoleContext } from './context.js'
import { ConsoleError } from './errors.js'

export interface ListMemoriesInput {
  /** 原始 agentId（空串 = 不按 agent 过滤）。 */
  agentId: string
  text: string
  kinds: string[]
  emotions: string[]
  trustMin: number
  limit: number
  /** query.global === '1'。 */
  global: boolean
}

export interface MemoryRow {
  entity_id: string
  version_id: string
  kind: string
  subject_key: string
  text: string
  workspace_id: string
  agent_id: string
  trust: number
  salience: number
  status: string
  last_recalled_at: number
  distill_status: string
  valid_from: number
  emo_label: EmotionLabel | null
  emo_subject: string | null
  emo_trigger: string | null
  emo_intensity: number | null
}

export interface QueryMemoriesInput {
  workspaceId: string
  agentId: string
  text: string
  kinds: string[]
  limit: number
}

/**
 * 控制台列表查询（当前快照，不走向量）：按 entity/version 关联，过滤活跃与隔离中的条目。
 * 这里直连 SQL 是刻意的——列表要读 emo_* 与 distill_status 等卡片级字段，
 * 走高层检索接口反而拿不到。
 */
export function queryMemories(
  ctx: ConsoleContext,
  input: QueryMemoriesInput,
): MemoryRow[] {
  const db = ctx.db
  if (!db) return []
  const clauses: string[] = [
    `e.workspace_id = ?`,
    `v.valid_until IS NULL`,
    `e.status IN ('active','quarantined')`,
  ]
  const params: unknown[] = [input.workspaceId]
  if (input.agentId) {
    clauses.push(`e.agent_id = ?`)
    params.push(input.agentId)
  }
  if (input.kinds.length > 0) {
    clauses.push(`e.kind IN (${input.kinds.map(() => '?').join(',')})`)
    params.push(...input.kinds)
  }
  if (input.text.trim()) {
    clauses.push(`v.text LIKE ? ESCAPE '\\'`)
    params.push(`%${input.text.trim().replace(/[%_\\]/g, (m) => `\\${m}`)}%`)
  }
  params.push(input.limit)
  return db.all<MemoryRow>(
    `SELECT e.entity_id, v.version_id, e.kind, e.subject_key, v.text,
            e.workspace_id, e.agent_id, e.trust, e.salience, e.status,
            e.last_recalled_at, v.distill_status, v.valid_from,
            v.emo_label, v.emo_subject, v.emo_trigger, v.emo_intensity
       FROM memory_entity e
       JOIN memory_version v ON v.entity_id = e.entity_id
      WHERE ${clauses.join(' AND ')}
      ORDER BY v.valid_from DESC
      LIMIT ?`,
    params,
  )
}

export function toMemoryCard(row: MemoryRow): MemoryCard {
  return {
    entityId: row.entity_id,
    versionId: row.version_id,
    kind: row.kind,
    subjectKey: row.subject_key,
    text: row.text,
    workspaceId: row.workspace_id,
    agentId: row.agent_id,
    trust: row.trust,
    salience: row.salience,
    status: row.status as MemoryCard['status'],
    distillStatus: row.distill_status as MemoryCard['distillStatus'],
    validFrom: row.valid_from,
    lastRecalledAt: row.last_recalled_at,
    topics: topicsOf(row.text, row.subject_key),
    emotion: row.emo_label
      ? {
          label: row.emo_label,
          subject: row.emo_subject ?? '',
          trigger: row.emo_trigger ?? '',
          intensity: row.emo_intensity ?? 0,
        }
      : null,
  }
}

export function listMemories(
  ctx: ConsoleContext,
  input: ListMemoriesInput,
): MemoryCard[] {
  const db = ctx.db
  if (!db) return []
  const rawAgentId = input.agentId
  const agentId = rawAgentId ? resolvePersonaId(db, rawAgentId) : ''
  const now = Date.now()
  const global =
    input.global && ctx.allowGlobalSearch
      ? {
          reason: 'console-global-search',
          issuedBy: 'console',
          issuedAt: now,
          ttlMs: ctx.globalSearchTtlMs,
        }
      : undefined
  const rows = queryMemories(ctx, {
    workspaceId: ctx.workspaceId,
    agentId: global ? '' : agentId,
    text: input.text,
    kinds: input.kinds,
    limit: Number.isFinite(input.limit) ? input.limit : 60,
  })
  if (global) {
    // 全局检索只签发短期令牌并留痕；真正的授权仍由记忆服务按令牌复核。
    db.run(
      `INSERT INTO audit_log (audit_id, workspace_id, agent_id, action, detail, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [auditId(now), ctx.workspaceId, agentId, 'memory.global-search', global.reason, now],
    )
  }
  const trustMin = Number.isFinite(input.trustMin) ? input.trustMin : 0
  return rows
    .filter((row) => row.trust >= trustMin)
    .filter((row) =>
      input.emotions.length === 0
        ? true
        : input.emotions.includes(row.emo_label ?? 'neutral'),
    )
    .map(toMemoryCard)
}

export interface FixEmotionInput {
  versionId: string
  label: string
  subject: string | null
  trigger: string | null
  intensity: number | null
  agentId?: string | undefined
}

export async function fixMemoryEmotion(
  ctx: ConsoleContext,
  input: FixEmotionInput,
): Promise<{ versionId: string; changed: boolean }> {
  const fix = ctx.fixEmotion
  if (!fix) throw new ConsoleError('emotion-unavailable', '情感纠错服务尚未就绪', 503)
  if (!isEmotionLabel(input.label)) {
    throw new ConsoleError('bad-emotion-label', `非法情感标签：${input.label}`)
  }
  const result = await fix(input)
  if (!result.changed) {
    throw new ConsoleError('not-found', `版本不存在：${input.versionId}`, 404)
  }
  return result
}

export interface ForgetMemoryRequest {
  entityId: string
  agentId: string
}

export async function forgetMemory(
  ctx: ConsoleContext,
  input: ForgetMemoryRequest,
): Promise<{ forgotten: boolean }> {
  const forget = ctx.forgetMemory
  if (!forget) throw new ConsoleError('forget-unavailable', '记忆删除服务尚未就绪', 503)
  const result = await forget(input)
  if (!result.exists) {
    throw new ConsoleError('memory-not-found', '记忆不存在或不属于当前会话', 404)
  }
  return { forgotten: result.forgotten }
}

export interface EditMemoryRequest {
  entityId: string
  agentId: string
  text: string
}

export async function editMemory(
  ctx: ConsoleContext,
  input: EditMemoryRequest,
): Promise<{ versionId: string }> {
  const edit = ctx.editMemory
  if (!edit) throw new ConsoleError('edit-unavailable', '记忆编辑服务尚未就绪', 503)
  const result = await edit(input)
  if (result.versionId === '') {
    throw new ConsoleError('memory-not-found', '记忆不存在或不属于当前会话', 404)
  }
  return result
}
