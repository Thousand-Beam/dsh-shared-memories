/**
 * dsh-shared-memories — 隔离区列表与裁决（/quarantine、/quarantine/approve、/quarantine/destroy）
 */

import type { EmotionAttribution } from '../../../shared/types.js'
import { isEmotionLabel } from '../../../shared/types.js'
import type { QuarantineItem } from '../../../shared/console-api.js'
import type { MemoriesApiDeps, RequestContext, RouteDefinition } from '../deps.js'
import { ApiError } from '../errors.js'
import { ok, readJson, reqStr, sendJson, str } from '../respond.js'

function listQuarantine(deps: MemoriesApiDeps, url: URL): QuarantineItem[] {
  const db = deps.db()
  if (!db) return []
  const agentId = url.searchParams.get('agentId') ?? ''
  const clauses = [`workspace_id = ?`, `status = 'pending'`]
  const params: unknown[] = [deps.workspaceId]
  if (agentId) {
    clauses.push(`agent_id = ?`)
    params.push(agentId)
  }
  try {
    return db
      .all<{
        quarantine_id: string
        reason: string
        score: number
        payload: string
        created_at: number
      }>(
        `SELECT quarantine_id, reason, score, payload, created_at FROM quarantine
          WHERE ${clauses.join(' AND ')} ORDER BY created_at DESC LIMIT 200`,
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

/**
 * 隔离区裁决。
 * 关键事实：被拦下的内容**从未写入时间树**（PoisonGuard 在写入前就 return 了），
 * 所以 quarantine 表里没有 entity_id——"销毁"只是把状态改掉，"洗白"必须重新
 * 走一次 TemporalTree.openVersion 才算真的进了记忆。审批人写 audit_log，
 * 不去污染隔离表结构。
 */
async function resolveQuarantine(
  deps: MemoriesApiDeps,
  quarantineId: string,
  approve: boolean,
  by: string,
): Promise<void> {
  const db = deps.db()
  if (!db) throw new ApiError('not-ready', '记忆库尚未就绪', 503)
  const row = db.one<{ payload: string; agent_id: string }>(
    `SELECT payload, agent_id FROM quarantine WHERE quarantine_id = ? AND workspace_id = ?`,
    [quarantineId, deps.workspaceId],
  )
  if (!row) throw new ApiError('not-found', `隔离条目不存在：${quarantineId}`, 404)

  const payload = parseQuarantinePayload(row.payload)
  const reopen = deps.reopenQuarantine

  // 先校验、后改状态：否则洗白失败会留下一条"已批准但没进记忆"的幽灵记录。
  if (approve) {
    if (!reopen) {
      throw new ApiError('reopen-unavailable', '当前装配未提供洗白写回能力，可改用「导入记忆」手动迁移', 503)
    }
    if (!payload.text.trim()) {
      throw new ApiError('payload-empty', '该隔离条目没有可洗白的内容', 422)
    }
  }

  // 改状态（audit + journal 落账）统一走 PoisonGuard，归属校验在 guard 内做。
  const verdict = approve ? deps.approveQuarantine : deps.destroyQuarantine
  if (!verdict) throw new ApiError('verdict-unavailable', '当前装配未提供隔离区裁决能力', 503)
  await verdict({ quarantineId, agentId: row.agent_id, by })

  if (!approve || !reopen) return
  await reopen({
    quarantineId,
    agentId: row.agent_id,
    text: payload.text,
    kind: payload.kind,
    subjectKey: payload.subjectKey || `quarantine:${quarantineId}`,
    emotion: payload.emotion,
  })
}

interface QuarantinePayload {
  text: string
  kind: string
  subjectKey: string
  emotion: EmotionAttribution | null
}

/** 容错解析：隔离表本来就是"坏数据"的收容所，读它时不能再假设结构一定对。 */
function parseQuarantinePayload(raw: string): QuarantinePayload {
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    return { text: raw, kind: 'fact', subjectKey: '', emotion: null }
  }
  const record = (value ?? {}) as Record<string, unknown>
  const emotionRaw = record.emotion as Record<string, unknown> | null | undefined
  const emotion: EmotionAttribution | null =
    emotionRaw && isEmotionLabel(emotionRaw.label)
      ? {
          subject: typeof emotionRaw.subject === 'string' ? emotionRaw.subject : '',
          trigger: typeof emotionRaw.trigger === 'string' ? emotionRaw.trigger : '',
          label: emotionRaw.label,
          intensity: typeof emotionRaw.intensity === 'number' ? emotionRaw.intensity : 0.5,
          // confidence 恒为 0：用户点的是"这段文字可以放进来"，不是"这个情感标签是对的"。
          // 置信度为 0 会被时间树的情感闸门整块丢弃——这正是我们想要的：
          // 洗白的是事实，不是模型对事实的情绪判断。
          confidence: 0,
        }
      : null
  return {
    text: typeof record.text === 'string' ? record.text : '',
    kind: typeof record.kind === 'string' ? record.kind : 'fact',
    subjectKey: typeof record.subjectKey === 'string' ? record.subjectKey : '',
    emotion,
  }
}

function handleListQuarantine({ res, deps, url }: RequestContext): void {
  return sendJson(res, 200, ok(listQuarantine(deps, url)))
}

async function handleQuarantineVerdict({ req, res, deps, path }: RequestContext): Promise<void> {
  const body = await readJson(req)
  const quarantineId = reqStr(body, 'quarantineId')
  const by = str(body.by) ?? 'user'
  const approve = path.endsWith('/approve')
  // 隔离区的两个动作都要写库，恢复未就绪时一律拒绝（只读降级模式）。
  deps.barrier.assertWritable(approve ? 'quarantine-approve' : 'quarantine-destroy')
  await resolveQuarantine(deps, quarantineId, approve, by)
  return sendJson(res, 200, ok({ quarantineId }))
}

const quarantineRoutes: RouteDefinition[] = [
  { method: 'GET', path: '/quarantine', handle: handleListQuarantine },
  { method: 'POST', path: '/quarantine/approve', handle: handleQuarantineVerdict },
  { method: 'POST', path: '/quarantine/destroy', handle: handleQuarantineVerdict },
]

export { quarantineRoutes }
