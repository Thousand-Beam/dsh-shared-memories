/**
 * dsh-shared-memories — 控制台隔离区领域服务
 * ---------------------------------------------------------------------------
 * 读待审隔离条目、批准/销毁裁决。批准时先让裁决器落状态，再调 reopenQuarantine
 * 把内容洗白成正式记忆版本；两者任一不可用都按原错误码拒绝。
 */

import type { QuarantineItem } from '../../../shared/console-api.js'
import type { EmotionAttribution, EmotionLabel } from '../../../shared/types.js'
import { isEmotionLabel } from '../../../shared/types.js'
import type { ConsoleContext } from './context.js'
import { ConsoleError } from './errors.js'

export interface QuarantineRow {
  quarantine_id: string
  reason: string
  score: number
  payload: string
  created_at: number
}

export interface QuarantinePayload {
  text: string
  kind: string
  subjectKey: string
  emotion: EmotionAttribution | null
}

export function listQuarantine(ctx: ConsoleContext, agentId: string): QuarantineItem[] {
  const db = ctx.db
  if (!db) return []
  const clauses: string[] = [`workspace_id = ?`, `status = 'pending'`]
  const params: unknown[] = [ctx.workspaceId]
  if (agentId) {
    clauses.push(`agent_id = ?`)
    params.push(agentId)
  }
  try {
    return db
      .all<QuarantineRow>(
        `SELECT quarantine_id, reason, score, payload, created_at FROM quarantine
          WHERE ${clauses.join(' AND ')}
          ORDER BY created_at DESC LIMIT 200`,
        params,
      )
      .map((row) => ({
        quarantineId: row.quarantine_id,
        reason: row.reason,
        score: row.score,
        payload: row.payload,
        createdAt: row.created_at,
      }))
  } catch {
    return []
  }
}

export function parseQuarantinePayload(raw: string): QuarantinePayload {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>
    const emo = parsed.emotion as Record<string, unknown> | null | undefined
    let emotion: EmotionAttribution | null = null
    if (emo && typeof emo.label === 'string' && isEmotionLabel(emo.label)) {
      emotion = {
        subject: typeof emo.subject === 'string' ? emo.subject : '',
        trigger: typeof emo.trigger === 'string' ? emo.trigger : '',
        label: emo.label as EmotionLabel,
        intensity: typeof emo.intensity === 'number' ? emo.intensity : 0.5,
        confidence: 0,
      }
    }
    return {
      text: typeof parsed.text === 'string' ? parsed.text : '',
      kind: typeof parsed.kind === 'string' ? parsed.kind : 'fact',
      subjectKey: typeof parsed.subjectKey === 'string' ? parsed.subjectKey : '',
      emotion,
    }
  } catch {
    return { text: raw, kind: 'fact', subjectKey: '', emotion: null }
  }
}

export async function resolveQuarantine(
  ctx: ConsoleContext,
  quarantineId: string,
  approve: boolean,
  by: string,
): Promise<void> {
  const db = ctx.db
  if (!db) throw new ConsoleError('not-ready', '记忆库尚未就绪', 503)
  const row = db.one<{ payload: string; agent_id: string }>(
    `SELECT payload, agent_id FROM quarantine WHERE quarantine_id = ? AND workspace_id = ?`,
    [quarantineId, ctx.workspaceId],
  )
  if (!row) throw new ConsoleError('not-found', `隔离条目不存在：${quarantineId}`, 404)
  const payload = parseQuarantinePayload(row.payload)
  const reopen = ctx.reopenQuarantine
  if (approve) {
    if (!reopen) {
      throw new ConsoleError(
        'reopen-unavailable',
        '当前装配未提供洗白写回能力，可改用「导入记忆」手动迁移',
        503,
      )
    }
    if (!payload.text.trim()) {
      throw new ConsoleError('payload-empty', '该隔离条目没有可洗白的内容', 422)
    }
  }
  const verdict = approve ? ctx.approveQuarantine : ctx.destroyQuarantine
  if (!verdict) {
    throw new ConsoleError('verdict-unavailable', '当前装配未提供隔离区裁决能力', 503)
  }
  await verdict({ quarantineId, agentId: row.agent_id, by })
  if (approve && reopen) {
    await reopen({
      quarantineId,
      agentId: row.agent_id,
      text: payload.text,
      kind: payload.kind,
      subjectKey: payload.subjectKey || `quarantine:${quarantineId}`,
      emotion: payload.emotion,
    })
  }
}
