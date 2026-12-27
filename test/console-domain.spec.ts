/**
 * 控制台领域层（host/memory/console/**）单测。
 * ---------------------------------------------------------------------------
 * 第二轮分层解耦后，原来长在 HTTP handler 里的规则校验、人格列表 SQL 与错误
 * 映射下沉到了领域层。这里直接调领域函数（不经过 HTTP）验证：
 *   1. Persona 规则卡片的缺省/校验/归一化与写路径；
 *   2. traits 的纯对象/有限数值校验；
 *   3. listAgents SQL 新位置的分层过滤与排序；
 *   4. ConsoleError 由 statusOf 映射成 {status, code}，ApiError 仍可用。
 */

import assert from 'node:assert/strict'
import test from 'node:test'
import { RULE_CARD_MAX_CHARS, RULE_CARD_SLOTS } from '../src/shared/persona-tone.js'
import { ConsoleError } from '../src/host/memory/console/errors.js'
import {
  parsePersonaWrite,
  parseRuleCardsInput,
  readPersona,
  writePersona,
} from '../src/host/memory/console/persona.js'
import { listAgents } from '../src/host/memory/console/state.js'
import type { ConsoleContext } from '../src/host/memory/console/context.js'
import { ApiError, statusOf } from '../src/host/http/errors.js'
import { openTestDb } from './helpers/db.js'

function baseCtx(db: ConsoleContext['db']): ConsoleContext {
  return {
    db,
    workspaceId: 'ws_console',
    deviceId: 'devA',
    allowGlobalSearch: false,
    globalSearchTtlMs: 60_000,
    snapshotKeep: 5,
  }
}

function assertConsoleError(fn: () => unknown, code: string, status = 400): void {
  assert.throws(fn, (error: unknown) => {
    assert.ok(error instanceof ConsoleError, '应抛出 ConsoleError')
    assert.equal(error.code, code)
    assert.equal(error.status, status)
    return true
  })
}

test('parseRuleCardsInput：缺省沿用已有卡片，出现时修剪去空', () => {
  assert.deepEqual(parseRuleCardsInput(undefined, ['旧卡片']), ['旧卡片'])
  assert.deepEqual(parseRuleCardsInput(null, ['旧卡片']), ['旧卡片'])
  assert.deepEqual(parseRuleCardsInput(['  第一张  ', '', '   ', '第二张'], ['旧卡片']), ['第一张', '第二张'])
  assert.deepEqual(parseRuleCardsInput([], ['旧卡片']), [])
})

test('parseRuleCardsInput：类型/长度/数量越界一律 ConsoleError(bad-rule-cards, 400)', () => {
  assertConsoleError(() => parseRuleCardsInput('不是数组', []), 'bad-rule-cards')
  assertConsoleError(() => parseRuleCardsInput([1], []), 'bad-rule-cards')
  assertConsoleError(
    () => parseRuleCardsInput(['字'.repeat(RULE_CARD_MAX_CHARS + 1)], []),
    'bad-rule-cards',
  )
  const tooMany = Array.from({ length: RULE_CARD_SLOTS + 1 }, (_, i) => `卡片${i + 1}`)
  assertConsoleError(() => parseRuleCardsInput(tooMany, []), 'bad-rule-cards')
})

test('parseTraitsInput（经 parsePersonaWrite）：traits 必须是纯对象且值为有限数', () => {
  const ctx = baseCtx(undefined)
  assertConsoleError(
    () => parsePersonaWrite(ctx, { agentId: 'a', traits: [0.5] }),
    'bad-traits',
  )
  assertConsoleError(
    () => parsePersonaWrite(ctx, { agentId: 'a', traits: 'curiosity=0.8' }),
    'bad-traits',
  )
  assertConsoleError(
    () => parsePersonaWrite(ctx, { agentId: 'a', traits: { curiosity: 'high' } }),
    'bad-traits',
  )
  const parsed = parsePersonaWrite(ctx, { agentId: 'a', traits: { curiosity: 2, fear: -1 } })
  assert.deepEqual(parsed.traits, { curiosity: 1, fear: 0 })
  assert.deepEqual(parsePersonaWrite(ctx, { agentId: 'a' }).traits, {})
})

test('parsePersonaWrite：缺 name 保留已有名字，非法 agentId 拒绝', async (t) => {
  const db = await openTestDb(t)
  if (!db) return
  assertConsoleError(
    () => parsePersonaWrite(baseCtx(db), { agentId: '../../etc' }),
    'invalid-agent-id',
  )
  const ctx = baseCtx(db)
  await writePersona(ctx, { agentId: 'lead', name: '普瑞赛斯', ruleCards: ['第一张'] })
  const parsed = parsePersonaWrite(ctx, { agentId: 'lead', traits: { curiosity: 0.8 } })
  assert.equal(parsed.name, '普瑞赛斯')
  assert.deepEqual(parsed.ruleCards, ['第一张'])
  const empty = parsePersonaWrite(ctx, { agentId: 'fresh', name: '' })
  assert.equal(empty.name, 'fresh')
})

test('writePersona：传 ruleCards 时先校验再交给 setPersona；坏卡片不调用', async (t) => {
  const db = await openTestDb(t)
  if (!db) return
  const seen: unknown[] = []
  const ctx: ConsoleContext = {
    ...baseCtx(db),
    setPersona: async (input) => {
      seen.push(input)
      return {
        agentId: input.agentId,
        workspaceId: 'ws_console',
        name: input.name,
        age: input.age,
        traits: input.traits,
        baselineHash: input.baselineHash,
        ruleCards: input.ruleCards,
        updatedAt: 1,
      }
    },
  }
  await assert.rejects(
    writePersona(ctx, { agentId: 'lead', ruleCards: ['ok', 'x', 'y'] }),
    (error: unknown) => error instanceof ConsoleError && error.code === 'bad-rule-cards',
  )
  assert.equal(seen.length, 0)
  const doc = await writePersona(ctx, {
    agentId: 'lead',
    name: '普瑞赛斯',
    age: 20,
    traits: { curiosity: 0.9 },
    baselineHash: 'h',
    ruleCards: ['回答先给结论'],
  })
  assert.deepEqual(doc.ruleCards, ['回答先给结论'])
  assert.equal(seen.length, 1)
})

test('readPersona：default 缺省返回空壳，显式不存在的 id 抛 404', async (t) => {
  const db = await openTestDb(t)
  if (!db) return
  const ctx = baseCtx(db)
  const empty = readPersona(ctx, 'default')
  assert.equal(empty.agentId, 'default')
  assert.equal(empty.age, 10)
  assert.deepEqual(empty.ruleCards, [])
  assertConsoleError(() => readPersona(ctx, 'ghost'), 'persona-not-found', 404)
})

test('listAgents（新位置）：无库返回空；过滤无名空壳并映射 traits/字段', async (t) => {
  assert.deepEqual(listAgents(baseCtx(undefined)), [])
  const db = await openTestDb(t)
  if (!db) return
  const ctx = baseCtx(db)
  db.run(
    `INSERT INTO persona_state (agent_id, workspace_id, name, age, traits, baseline_hash, updated_at, rule_cards)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ['z_bob', 'ws_console', 'Bob', 30, '{"curiosity":0.4,"bad":"x"}', '', 1, '[]'],
  )
  db.run(
    `INSERT INTO persona_state (agent_id, workspace_id, name, age, traits, baseline_hash, updated_at, rule_cards)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ['a_empty', 'ws_console', '', 10, '{}', '', 1, '[]'],
  )
  db.run(
    `INSERT INTO persona_state (agent_id, workspace_id, name, age, traits, baseline_hash, updated_at, rule_cards)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ['alice', 'ws_console', 'Alice', 18, '{"curiosity":0.7}', '', 1, '[]'],
  )
  db.run(
    `INSERT INTO persona_state (agent_id, workspace_id, name, age, traits, baseline_hash, updated_at, rule_cards)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ['other_ws', 'ws_other', 'Other', 18, '{}', '', 1, '[]'],
  )
  // 没有 identity 访问器时，无名空壳也保留（与原 handler 行为一致）。
  const agents = listAgents(ctx)
  assert.deepEqual(agents.map((a) => a.agentId), ['a_empty', 'alice', 'z_bob'])
  const bob = agents[2]!
  assert.equal(bob.name, 'Bob')
  assert.equal(bob.age, 30)
  assert.deepEqual(bob.traits, { curiosity: 0.4 })
  assert.equal(bob.memoryCount, 0)
  assert.equal(bob.skillCount, 0)
  assert.equal(bob.workspaceId, 'ws_console')
  const empty = agents[0]!
  assert.equal(empty.name, '')
  assert.equal(empty.sessionCount, 1)

  // 有 identity 绑定时，既没名字又没记忆、也未被绑定的人格被滤掉。
  const fakeIdentity = {
    all: () => [{ personaId: 'alice' }],
    sessionsOf: () => ['s1', 's2'],
  }
  const withIdentity: ConsoleContext = {
    ...ctx,
    // PersonaIdentityStore 是带私有字段的类，这里只打桩 listAgents 用到的两个方法。
    identity: (() => fakeIdentity) as unknown as ConsoleContext['identity'],
  }
  const filtered = listAgents(withIdentity)
  assert.deepEqual(filtered.map((a) => a.agentId), ['alice', 'z_bob'])
  assert.equal(filtered[0]!.sessionCount, 2)
})

test('statusOf：ConsoleError 映射 {status, code}，ApiError 仍按自身字段映射', () => {
  assert.deepEqual(statusOf(new ConsoleError('bad-rule-cards', '坏卡片')), {
    status: 400,
    code: 'bad-rule-cards',
  })
  assert.deepEqual(statusOf(new ConsoleError('persona-not-found', '不存在', 404)), {
    status: 404,
    code: 'persona-not-found',
  })
  assert.deepEqual(statusOf(new ConsoleError('reopen-unavailable', '没装配', 503)), {
    status: 503,
    code: 'reopen-unavailable',
  })
  assert.deepEqual(statusOf(new ApiError('bad-json', '不是 JSON')), {
    status: 400,
    code: 'bad-json',
  })
  assert.deepEqual(statusOf(new ApiError('body-too-large', '太大', 413)), {
    status: 413,
    code: 'body-too-large',
  })
  assert.deepEqual(statusOf(new Error('boom')), { status: 500, code: 'request-failed' })
})
