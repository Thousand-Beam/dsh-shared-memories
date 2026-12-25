/**
 * dsh-shared-memories — 记忆列表、情感纠错、忘记与编辑
 */

import type { SqlDriver } from '../../../shared/types.js'
import { isEmotionLabel } from '../../../shared/types.js'
import type { GlobalToken } from '../../../shared/scope.js'
import { resolvePersonaId } from '../../memory/persona-identity.js'
import { topicsOf } from '../../../shared/topics.js'
import type { MemoryCard } from '../../../shared/console-api.js'
import type { MemoriesApiDeps, RequestContext, RouteDefinition } from '../deps.js'
import { ApiError } from '../errors.js'
import { auditId, num, ok, readJson, reqStr, sendJson, str } from '../respond.js'

/**
 * 记忆列表。
 *
 * 注意这里的 `global` 处理：UI 上的"全局检索"开关不等于授权。只要用户打开它，
 * 服务端就签发一张短期 GlobalToken（带 reason/issuedBy/ttl），交给 ScopedQuery
 * 校验——这样"绕过隔离"永远是一次被记录的、有过期时间的动作，不是一个布尔位。
 */
function listMemories(deps: MemoriesApiDeps, url: URL): MemoryCard[] {
  const db = deps.db()
  if (!db) return []
  const rawAgentId = url.searchParams.get('agentId') ?? ''
  // P1-D：这里必须和 forget/edit/import 一样把会话 id 解析成人格 id。
  // 记忆是写在 personaId 下的（写路径 scope.agentId = personaId），列表却拿原始
  // 会话 id 直接查，前端换会话后传新 id 就"列表 0 条"——同一批数据删除/编辑能
  // 命中、列表却看不见。resolvePersonaId 是纯查询（查不到返回原值），不写库。
  const agentId = rawAgentId ? resolvePersonaId(db, rawAgentId) : ''
  const query = url.searchParams.get('q') ?? ''
  const kinds = (url.searchParams.get('kinds') ?? '').split(',').filter(Boolean)
  const emotions = (url.searchParams.get('emotions') ?? '').split(',').filter(Boolean)
  const trustMin = Number(url.searchParams.get('trustMin') ?? '0')
  const limit = Number(url.searchParams.get('limit') ?? '60')
  const wantGlobal = url.searchParams.get('global') === '1'
  const now = Date.now()

  const global: GlobalToken | undefined =
    wantGlobal && deps.config.isolation.allowGlobalSearch
      ? {
          reason: 'console-global-search',
          issuedBy: 'console',
          issuedAt: now,
          ttlMs: deps.config.isolation.globalSearchTtlMs,
        }
      : undefined

  const rows = queryMemories(db, {
    workspaceId: deps.workspaceId,
    // V62-06：全局检索签发成功后查询不再按 agent 过滤——否则"全局"只是写一条
    // 永远没人看的审计，UI 上看起来跨 Agent 检索了、实际只返回当前会话的记忆。
    agentId: global ? '' : agentId,
    text: query,
    kinds,
    limit: Number.isFinite(limit) ? limit : 60,
  })
  // 全局检索这次真的被用上了就把令牌里的理由写进审计：越界访问必须留痕。
  if (global) {
    db.run(
      `INSERT INTO audit_log (audit_id, workspace_id, agent_id, action, detail, created_at)
       VALUES (?,?,?,?,?,?)`,
      [auditId(now), deps.workspaceId, agentId, 'memory.global-search', global.reason, now],
    )
  }
  return rows
    .filter((row) => row.trust >= (Number.isFinite(trustMin) ? trustMin : 0))
    .filter((row) => (emotions.length === 0 ? true : emotions.includes(row.emotion?.label ?? 'neutral')))
}

/** 直接 SQL：控制台要的是"这个 Agent 的全部卡片"，不是 top-K 语义检索。 */
function queryMemories(
  db: SqlDriver,
  input: { workspaceId: string; agentId: string; text: string; kinds: string[]; limit: number },
): MemoryCard[] {
  const clauses = [`e.workspace_id = ?`, `v.valid_until IS NULL`, `e.status IN ('active','quarantined')`]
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
    params.push(`%${input.text.trim().replace(/[%_\\]/g, (match) => `\\${match}`)}%`)
  }
  params.push(input.limit)
  const rows = db.all<{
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
    distill_status: string
    valid_from: number
    last_recalled_at: number
    emo_label: string | null
    emo_subject: string | null
    emo_trigger: string | null
    emo_intensity: number | null
  }>(
    `SELECT e.entity_id, v.version_id, e.kind, e.subject_key, v.text,
            e.workspace_id, e.agent_id, e.trust, e.salience, e.status, e.last_recalled_at,
            v.distill_status, v.valid_from,
            v.emo_label, v.emo_subject, v.emo_trigger, v.emo_intensity
       FROM memory_entity e JOIN memory_version v ON v.entity_id = e.entity_id
      WHERE ${clauses.join(' AND ')}
      ORDER BY v.valid_from DESC
      LIMIT ?`,
    params,
  )
  return rows.map((row) => ({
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
  }))
}

function handleListMemories({ res, deps, url }: RequestContext): void {
  return sendJson(res, 200, ok(listMemories(deps, url)))
}

async function handleEmotion({ req, res, deps }: RequestContext): Promise<void> {
  const body = await readJson(req)
  const fix = deps.fixEmotion
  if (!fix) throw new ApiError('emotion-unavailable', '情感纠错服务尚未就绪', 503)
  deps.barrier.assertWritable('emotion-fix')
  const versionId = reqStr(body, 'versionId')
  const label = str(body.label) ?? ''
  // 标签合法性在路由层拦截：deps.fixEmotion 内部只负责落库，不在 HTTP 层抛域错误。
  if (!isEmotionLabel(label)) throw new ApiError('bad-emotion-label', `非法情感标签：${label}`, 400)
  const result = await fix({
    versionId,
    label,
    subject: str(body.subject) ?? null,
    trigger: str(body.trigger) ?? null,
    intensity: num(body.intensity) ?? null,
    agentId: str(body.agentId) ?? undefined,
  })
  // P1-F：版本不存在时不再假 200，改 404，让前端能区分"改到了"和"改了个寂寞"。
  if (!result.changed) throw new ApiError('not-found', `版本不存在：${versionId}`, 404)
  return sendJson(res, 200, ok(result))
}

async function handleMemoryForget({ req, res, deps }: RequestContext): Promise<void> {
  const body = await readJson(req)
  const forget = deps.forgetMemory
  if (!forget) throw new ApiError('forget-unavailable', '记忆删除服务尚未就绪', 503)
  deps.barrier.assertWritable('memory-forget')
  const result = await forget({
    entityId: reqStr(body, 'entityId'),
    agentId: str(body.agentId) ?? 'default',
  })
  // P1-F：entityId 从未存在（id 拼错）→ 404；已 forgotten 的重复删 → 幂等 200 false。
  if (!result.exists) throw new ApiError('memory-not-found', '记忆不存在或不属于当前会话', 404)
  return sendJson(res, 200, ok({ forgotten: result.forgotten }))
}

async function handleMemoryEdit({ req, res, deps }: RequestContext): Promise<void> {
  const body = await readJson(req)
  const edit = deps.editMemory
  if (!edit) throw new ApiError('edit-unavailable', '记忆编辑服务尚未就绪', 503)
  deps.barrier.assertWritable('memory-edit')
  const result = await edit({
    entityId: reqStr(body, 'entityId'),
    agentId: str(body.agentId) ?? 'default',
    text: reqStr(body, 'text'),
  })
  if (result.versionId === '') throw new ApiError('memory-not-found', '记忆不存在或不属于当前会话', 404)
  return sendJson(res, 200, ok(result))
}

const memoriesRoutes: RouteDefinition[] = [
  { method: 'GET', path: '/memories', handle: handleListMemories },
  { method: 'POST', path: '/emotion', handle: handleEmotion },
  { method: 'POST', path: '/memory/forget', handle: handleMemoryForget },
  { method: 'POST', path: '/memory/edit', handle: handleMemoryEdit },
]

export { memoriesRoutes }
