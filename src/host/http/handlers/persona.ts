/**
 * dsh-shared-memories — 人格读写与规则卡片（GET/POST /persona）
 */

import type { SqlDriver } from '../../../shared/types.js'
import { isSafeScopeToken } from '../../../shared/scope.js'
import { normalizeRuleCards, RULE_CARD_MAX_CHARS, RULE_CARD_SLOTS } from '../../../shared/persona-tone.js'
import { resolvePersonaId } from '../../memory/persona-identity.js'
import type { PersonaDoc } from '../../../shared/console-api.js'
import type { MemoriesApiDeps, RequestContext, RouteDefinition } from '../deps.js'
import { ApiError } from '../errors.js'
import { auditId, num, ok, readJson, sendJson, str } from '../respond.js'
import { parseTraits } from '../scope.js'

/**
 * 读人格。`baseline_hash` 一起返回，是为了让 UI 能显示那把"锁"：
 * 哈希变了 = 底线声明被改过，控制台必须弹强确认，而不是静默接受。
 */
function readPersona(deps: MemoriesApiDeps, url: URL): PersonaDoc {
  const rawAgentId = url.searchParams.get('agentId') ?? 'default'
  const db = deps.db()
  // P1-D：persona_state.agent_id 存的是**人格 id**（不是会话 id），这里同样要过
  // 一遍 resolvePersonaId，否则前端传会话 id 时查不到已写的人格、凭空返回默认值。
  const agentId = db ? resolvePersonaId(db, rawAgentId) : rawAgentId
  const empty: PersonaDoc = {
    agentId,
    workspaceId: deps.workspaceId,
    name: agentId,
    age: 10,
    traits: {},
    baselineHash: '',
    ruleCards: [],
    updatedAt: 0,
  }
  if (!db) return empty
  const row = db.one<{
    name: string
    age: number
    traits: string
    baseline_hash: string
    rule_cards?: string
    updated_at: number
  }>(
    `SELECT name, age, traits, baseline_hash, rule_cards, updated_at FROM persona_state
      WHERE agent_id = ? AND workspace_id = ?`,
    [agentId, deps.workspaceId],
  )
  if (!row) {
    // P1-D：明确指定了不存在的 id 时返回 404，不凭空造一个"默认人格"。
    // `default` 是"用户还没写过人格"的合法初态，仍返回空文档让 UI 有初值。
    if (rawAgentId !== 'default') throw new ApiError('persona-not-found', `人格不存在：${rawAgentId}`, 404)
    return empty
  }
  return {
    agentId,
    workspaceId: deps.workspaceId,
    // T7-2：读侧如实返回。空串是合法值（历史脏数据/其他写入路径），不能悄悄回退成
    // agentId，否则用户会误以为名字还在——写侧（V62-14）已保证缺 name 不抹回。
    name: row.name ?? agentId,
    age: row.age,
    traits: parseTraits(row.traits),
    baselineHash: row.baseline_hash,
    ruleCards: parseRuleCardsColumn(row.rule_cards),
    updatedAt: row.updated_at,
  }
}

/**
 * 写人格。**这是用户手改，不是特质微移**，所以不做 ±traitShiftMax 夹取——
 * 那个夹取是给"对话中自然漂移"用的；人手输入 0.8 就是 0.8。
 * 但仍然夹在 0..1，避免 UI 送进来 -3 这种脏数据。
 */
async function writePersona(deps: MemoriesApiDeps, body: Record<string, unknown>): Promise<PersonaDoc> {
  const db = deps.db()
  if (!db) throw new ApiError('not-ready', '记忆库尚未就绪', 503)
  const rawAgentId = str(body.agentId) ?? 'default'
  // D-09：非法 agentId（如 ../../etc 路径穿越）入库后，重启时 buildPrompt→ScopedQuery
  // 的 assertScope 会抛 invalid-agent-id 把整个宿主炸到起不来。写入前先拦，脏数据不落库。
  if (!isSafeScopeToken(rawAgentId)) {
    throw new ApiError('invalid-agent-id', 'agentId 含非法字符，拒绝写入', 400)
  }
  // P1-D：与 readPersona 对称，同样把会话 id 解析成人格 id 再写，否则前端传
  // 会话 id 时会在 persona_state 里另起一行（跟 ensureAgentRow 写的人格 id 对不上）。
  const agentId = resolvePersonaId(db, rawAgentId)
  if (!isSafeScopeToken(agentId)) {
    throw new ApiError('invalid-agent-id', '解析后的人格 id 含非法字符，拒绝写入', 400)
  }
  // V62-14（D-13）：POST /persona 不是「全量 PUT」。缺 name 时保留库里已有的名字，
  // 只有首次创建（库里还没有）才用 agentId 兜底——否则只改 traits/age 会把名字抹回 agentId。
  const name = (str(body.name) ?? readExistingPersonaName(db, agentId, deps.workspaceId) ?? agentId).slice(0, 40)
  const age = Math.min(999, Math.max(1, Math.round(num(body.age) ?? 10)))
  // D-14：traits 必须是「纯对象」。数组此前被误当 {0:x,1:y} 处理、字符串被静默丢弃成 {}，
  // 用户以为写进去了其实没有——这里直接 400，坏数据不落库也不装成功。
  if (body.traits !== undefined && body.traits !== null && (typeof body.traits !== 'object' || Array.isArray(body.traits))) {
    throw new ApiError('bad-traits', 'traits 必须是对象，形如 {"好奇心": 0.8}', 400)
  }
  // V62-20：traits 的值必须是有限数值。字符串/null 此前被 parseTraitsInput 静默丢弃成空，
  // 用户以为写进去了其实没有——这里逐键 400，坏值不落库也不装成功。
  if (body.traits && typeof body.traits === 'object' && !Array.isArray(body.traits)) {
    for (const [key, value] of Object.entries(body.traits as Record<string, unknown>)) {
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new ApiError('bad-traits', `traits.${key} 必须是有限数值`, 400)
      }
    }
  }
  const traits: Record<string, number> = {}
  for (const [key, value] of Object.entries(parseTraitsInput(body.traits))) {
    traits[key.slice(0, 32)] = Math.min(1, Math.max(0, value))
  }
  const baselineHash = str(body.baselineHash) ?? ''
  // 记忆规则卡片：没传就保留库里已有的（与 name 的缺省语义一致）；传了就整组替换，
  // 数量/单条长度越界直接 400——卡片是注入系统提示的硬约束，坏数据不落库也不装成功。
  const ruleCards = parseRuleCardsInput(body.ruleCards, readExistingRuleCards(db, agentId, deps.workspaceId))

  // v0.4：人格内容走 journal（persona.update），跨设备按 lc 因果排序收敛，消除旧实现
  // 直接写 persona_state 的 Last-Write-Wins（评价三实测并发改人格丢更新）。老宿主没有
  // setPersona 注入时退回下面的同步写，行为与 v0.3.8 完全一致。
  if (deps.setPersona) {
    return deps.setPersona({ agentId, name, age, traits, baselineHash, ruleCards })
  }

  const now = Date.now()
  db.run(
    `INSERT INTO persona_state (agent_id, workspace_id, name, age, traits, baseline_hash, updated_at, rule_cards)
     VALUES (?,?,?,?,?,?,?,?)
     ON CONFLICT(agent_id, workspace_id) DO UPDATE SET
       name = excluded.name, age = excluded.age, traits = excluded.traits,
       baseline_hash = excluded.baseline_hash, updated_at = excluded.updated_at,
       rule_cards = excluded.rule_cards`,
    [agentId, deps.workspaceId, name, age, JSON.stringify(traits), baselineHash, now, JSON.stringify(ruleCards)],
  )
  db.run(
    `INSERT INTO audit_log (audit_id, workspace_id, agent_id, action, detail, created_at)
     VALUES (?,?,?,?,?,?)`,
    [
      auditId(now),
      deps.workspaceId,
      agentId,
      'persona.edit',
      JSON.stringify({ name, age, traits, baselineHash, ruleCards }),
      now,
    ],
  )
  return { agentId, workspaceId: deps.workspaceId, name, age, traits, baselineHash, ruleCards, updatedAt: now }
}

type Db = NonNullable<ReturnType<MemoriesApiDeps['db']>>

/** 读库里已存的规则卡片（坏 JSON / 旧库没有该列时一律当空数组）。 */
function readExistingRuleCards(db: Db, agentId: string, workspaceId: string): string[] {
  try {
    const row = db.one<{ rule_cards?: string }>(
      `SELECT rule_cards FROM persona_state WHERE agent_id = ? AND workspace_id = ?`,
      [agentId, workspaceId],
    )
    return parseRuleCardsColumn(row?.rule_cards)
  } catch {
    return []
  }
}

function parseRuleCardsColumn(raw: unknown): string[] {
  if (typeof raw !== 'string' || raw.trim() === '') return []
  try {
    return normalizeRuleCards(JSON.parse(raw))
  } catch {
    return []
  }
}

/**
 * 解析 POST /persona 里的 ruleCards。
 *
 * 缺省（undefined / null）沿用 `fallback`；出现时必须是字符串数组：
 * 忽略空白项、去首尾空白，超过槽位数或单条超长直接 400。
 */
function parseRuleCardsInput(value: unknown, fallback: string[]): string[] {
  if (value === undefined || value === null) return normalizeRuleCards(fallback)
  if (!Array.isArray(value)) {
    throw new ApiError('bad-rule-cards', `ruleCards 必须是字符串数组，最多 ${RULE_CARD_SLOTS} 张`, 400)
  }
  const out: string[] = []
  for (const item of value) {
    if (typeof item !== 'string') throw new ApiError('bad-rule-cards', '每张记忆规则卡片必须是文本', 400)
    const text = item.trim()
    if (text === '') continue
    if (text.length > RULE_CARD_MAX_CHARS) {
      throw new ApiError('bad-rule-cards', `单张记忆规则卡片最多 ${RULE_CARD_MAX_CHARS} 字`, 400)
    }
    out.push(text)
  }
  if (out.length > RULE_CARD_SLOTS) {
    throw new ApiError('bad-rule-cards', `最多只能插入 ${RULE_CARD_SLOTS} 张记忆规则卡片`, 400)
  }
  return out
}

function parseTraitsInput(value: unknown): Record<string, number> {
  if (!value || typeof value !== 'object') return {}
  const out: Record<string, number> = {}
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    if (typeof raw === 'number' && Number.isFinite(raw)) out[key] = raw
  }
  return out
}

/** V62-14：读库里已有的人格名字；没有返回 undefined（首次创建走 agentId 兜底）。 */
function readExistingPersonaName(db: SqlDriver, agentId: string, workspaceId: string): string | undefined {
  const row = db.one<{ name: string | null }>(
    `SELECT name FROM persona_state WHERE agent_id = ? AND workspace_id = ?`,
    [agentId, workspaceId],
  )
  return row?.name ?? undefined
}

function handleReadPersona({ res, deps, url }: RequestContext): void {
  return sendJson(res, 200, ok(readPersona(deps, url)))
}

async function handleWritePersona({ req, res, deps }: RequestContext): Promise<void> {
  const body = await readJson(req)
  deps.barrier.assertWritable('persona-edit')
  return sendJson(res, 200, ok(await writePersona(deps, body)))
}

const personaRoutes: RouteDefinition[] = [
  { method: 'GET', path: '/persona', handle: handleReadPersona },
  { method: 'POST', path: '/persona', handle: handleWritePersona },
]

export { personaRoutes }
