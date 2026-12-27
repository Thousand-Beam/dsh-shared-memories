/**
 * dsh-shared-memories — 控制台人格领域服务
 * ---------------------------------------------------------------------------
 * 读写 persona_state，并把 traits / rule_cards 两列做过校验与归一化。
 * 写路径优先交给 setPersona（跨设备漫游走 journal）；装配未提供时才直接落库。
 */

import type { PersonaDoc } from '../../../shared/console-api.js'
import { isSafeScopeToken } from '../../../shared/scope.js'
import {
  normalizeRuleCards,
  RULE_CARD_MAX_CHARS,
  RULE_CARD_SLOTS,
} from '../../../shared/persona-tone.js'
import { resolvePersonaId } from '../persona-identity.js'
import { auditId } from './audit.js'
import type { ConsoleContext } from './context.js'
import { ConsoleError } from './errors.js'
import { parseTraits } from './scope.js'

export interface PersonaStateRow {
  name?: string
  age?: number
  traits?: string
  baseline_hash?: string
  rule_cards?: string
  updated_at?: number
}

/** 读人格：先按人格 id 解析，缺省人格不存在时返回空壳；显式指定了不存在的人格则 404。 */
export function readPersona(ctx: ConsoleContext, rawAgentId: string): PersonaDoc {
  const db = ctx.db
  const agentId = db ? resolvePersonaId(db, rawAgentId) : rawAgentId
  const empty: PersonaDoc = {
    agentId,
    workspaceId: ctx.workspaceId,
    name: agentId,
    age: 10,
    traits: {},
    baselineHash: '',
    ruleCards: [],
    updatedAt: 0,
  }
  if (!db) return empty
  const row = db.one<PersonaStateRow>(
    `SELECT name, age, traits, baseline_hash, rule_cards, updated_at
       FROM persona_state WHERE agent_id = ? AND workspace_id = ?`,
    [agentId, ctx.workspaceId],
  )
  if (!row) {
    if (rawAgentId !== 'default') {
      throw new ConsoleError('persona-not-found', `人格不存在：${rawAgentId}`, 404)
    }
    return empty
  }
  return {
    agentId,
    workspaceId: ctx.workspaceId,
    name: row.name ?? agentId,
    age: row.age ?? 10,
    traits: parseTraits(row.traits ?? ''),
    baselineHash: row.baseline_hash ?? '',
    ruleCards: parseRuleCardsColumn(row.rule_cards),
    updatedAt: row.updated_at ?? 0,
  }
}

export function readExistingPersonaName(
  ctx: ConsoleContext,
  agentId: string,
): string | undefined {
  const db = ctx.db
  if (!db) return undefined
  try {
    const row = db.one<{ name: string }>(
      `SELECT name FROM persona_state WHERE agent_id = ? AND workspace_id = ?`,
      [agentId, ctx.workspaceId],
    )
    return row?.name ?? undefined
  } catch {
    return undefined
  }
}

export function readExistingRuleCards(ctx: ConsoleContext, agentId: string): string[] {
  const db = ctx.db
  if (!db) return []
  try {
    const row = db.one<{ rule_cards: string }>(
      `SELECT rule_cards FROM persona_state WHERE agent_id = ? AND workspace_id = ?`,
      [agentId, ctx.workspaceId],
    )
    return parseRuleCardsColumn(row?.rule_cards)
  } catch {
    return []
  }
}

export function parseRuleCardsColumn(raw: string | undefined): string[] {
  if (!raw) return []
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return normalizeRuleCards(parsed)
  } catch {
    return []
  }
}

/**
 * 校验前端提交的 ruleCards。
 * - 字段缺省（undefined/null）→ 保留库里已有的卡片（没传 ≠ 要清空）。
 * - 类型/长度/数量不对 → 抛 ConsoleError('bad-rule-cards')，绝不静默截断。
 */
export function parseRuleCardsInput(
  value: unknown,
  fallback: string[],
): string[] {
  if (value === undefined || value === null) return normalizeRuleCards(fallback)
  if (!Array.isArray(value)) {
    throw new ConsoleError(
      'bad-rule-cards',
      `ruleCards 必须是字符串数组，最多 ${RULE_CARD_SLOTS} 张`,
    )
  }
  const out: string[] = []
  for (const item of value) {
    if (typeof item !== 'string') {
      throw new ConsoleError('bad-rule-cards', '每张记忆规则卡片必须是文本')
    }
    const text = item.trim()
    if (text === '') continue
    if (text.length > RULE_CARD_MAX_CHARS) {
      throw new ConsoleError(
        'bad-rule-cards',
        `单张记忆规则卡片最多 ${RULE_CARD_MAX_CHARS} 字`,
      )
    }
    out.push(text)
  }
  if (out.length > RULE_CARD_SLOTS) {
    throw new ConsoleError(
      'bad-rule-cards',
      `最多只能插入 ${RULE_CARD_SLOTS} 张记忆规则卡片`,
    )
  }
  return normalizeRuleCards(out)
}

/** traits 必须是对象，每个值都是有限数值；键名限长 32，数值夹到 [0,1]。 */
export function parseTraitsInput(value: unknown): Record<string, number> {
  if (value !== undefined && value !== null) {
    if (typeof value !== 'object' || Array.isArray(value)) {
      throw new ConsoleError('bad-traits', 'traits 必须是对象，形如 {"好奇心": 0.8}')
    }
    const out: Record<string, number> = {}
    for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
      if (typeof raw !== 'number' || !Number.isFinite(raw)) {
        throw new ConsoleError('bad-traits', `traits.${key} 必须是有限数值`)
      }
      out[key.slice(0, 32)] = Math.min(1, Math.max(0, raw))
    }
    return out
  }
  return {}
}

export interface WritePersonaInput {
  agentId?: string | undefined
  name?: string | undefined
  age?: number | undefined
  traits?: unknown
  baselineHash?: string | undefined
  ruleCards?: unknown
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function num(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

export interface WritePersonaParsed {
  agentId: string
  name: string
  age: number
  traits: Record<string, number>
  baselineHash: string
  ruleCards: string[]
}

/**
 * 写人格的校验 + 归一化（不含落库）。拆出来给领域单测直接调用。
 * 抛出的错误码与原 HTTP handler 逐字一致：invalid-agent-id / bad-traits / bad-rule-cards。
 */
export function parsePersonaWrite(
  ctx: ConsoleContext,
  body: WritePersonaInput,
): WritePersonaParsed {
  const rawAgentId = str(body.agentId) ?? 'default'
  if (!isSafeScopeToken(rawAgentId)) {
    throw new ConsoleError('invalid-agent-id', 'agentId 含非法字符，拒绝写入')
  }
  const agentId = ctx.db ? resolvePersonaId(ctx.db, rawAgentId) : rawAgentId
  if (!isSafeScopeToken(agentId)) {
    throw new ConsoleError('invalid-agent-id', '解析后的人格 id 含非法字符，拒绝写入')
  }
  const existingName = readExistingPersonaName(ctx, agentId)
  const name = (str(body.name) ?? existingName ?? agentId).slice(0, 40)
  const age = Math.min(999, Math.max(1, Math.round(num(body.age) ?? 10)))
  const traits = parseTraitsInput(body.traits)
  const baselineHash = str(body.baselineHash) ?? ''
  const existingCards = readExistingRuleCards(ctx, agentId)
  const ruleCards = parseRuleCardsInput(body.ruleCards, existingCards)
  return { agentId, name, age, traits, baselineHash, ruleCards }
}

export async function writePersona(
  ctx: ConsoleContext,
  body: Record<string, unknown>,
): Promise<PersonaDoc> {
  const db = ctx.db
  if (!db) throw new ConsoleError('not-ready', '记忆库尚未就绪', 503)
  const parsed = parsePersonaWrite(ctx, body)
  const { agentId, name, age, traits, baselineHash, ruleCards } = parsed
  if (ctx.setPersona) {
    return ctx.setPersona({ agentId, name, age, traits, baselineHash, ruleCards })
  }
  const now = Date.now()
  db.run(
    `INSERT INTO persona_state (agent_id, workspace_id, name, age, traits, baseline_hash, updated_at, rule_cards)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(agent_id, workspace_id) DO UPDATE SET
       name = excluded.name,
       age = excluded.age,
       traits = excluded.traits,
       baseline_hash = excluded.baseline_hash,
       updated_at = excluded.updated_at,
       rule_cards = excluded.rule_cards`,
    [
      agentId,
      ctx.workspaceId,
      name,
      age,
      JSON.stringify(traits),
      baselineHash,
      now,
      JSON.stringify(ruleCards),
    ],
  )
  db.run(
    `INSERT INTO audit_log (audit_id, workspace_id, agent_id, action, detail, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [
      auditId(now),
      ctx.workspaceId,
      agentId,
      'persona.edit',
      JSON.stringify({ name, age, traits, baselineHash, ruleCards }),
      now,
    ],
  )
  return {
    agentId,
    workspaceId: ctx.workspaceId,
    name,
    age,
    traits,
    baselineHash,
    ruleCards,
    updatedAt: now,
  }
}
