/**
 * 记忆规则卡片 + 人格底层声明 回归测试。
 * ---------------------------------------------------------------------------
 * 盯住四件事：
 *   1. 卡片归一化：修剪、去空、最多 RULE_CARD_SLOTS 张、单条封顶 RULE_CARD_MAX_CHARS；
 *   2. 卡片渲染带「不可覆盖」的优先级声明，且排在人格正文之后；
 *   3. renderPersona 永远带底层声明；卡片进提示；
 *   4. 旧库（v8 无 rule_cards 列）迁移到 v9 后默认空卡片、可读可写。
 */

import assert from 'node:assert/strict'
import test from 'node:test'
import { loadPersona, renderPersona, type PersonaSnapshot } from '../src/host/prompt/sections.js'
import { migrate, readSchemaVersion, SCHEMA_VERSION } from '../src/host/storage/schema.js'
import {
  normalizeRuleCards,
  PERSONA_FLOOR_LINE,
  renderRuleCards,
  RULE_CARD_MAX_CHARS,
  RULE_CARD_SLOTS,
} from '../src/shared/persona-tone.js'
import type { Scope } from '../src/shared/scope.js'
import { openTestDb } from './helpers/db.js'

const scope: Scope = { workspaceId: 'ws_cards', agentId: 'lead', deviceId: 'devA' }
const persona: PersonaSnapshot = {
  agentId: 'lead',
  name: '普瑞赛斯',
  traits: { curiosity: 0.8 },
  workspaceId: 'ws_cards',
}

test('normalizeRuleCards：修剪、去空、截长、最多两张，坏输入回落空数组', () => {
  assert.equal(RULE_CARD_SLOTS, 2)
  assert.deepEqual(normalizeRuleCards(['  第一张  ', '', '   ', '第二张', '第三张']), ['第一张', '第二张'])
  assert.equal(normalizeRuleCards(['字'.repeat(RULE_CARD_MAX_CHARS + 20)])[0]?.length, RULE_CARD_MAX_CHARS)
  assert.deepEqual(normalizeRuleCards('["来自JSON","另一张"]'), ['来自JSON', '另一张'])
  assert.deepEqual(normalizeRuleCards('not json'), [])
  assert.deepEqual(normalizeRuleCards(null), [])
  assert.deepEqual(normalizeRuleCards(42), [])
  assert.deepEqual(normalizeRuleCards({ 0: 'x' }), [])
  assert.deepEqual(normalizeRuleCards([1, 'ok', null]), ['ok'])
})

test('renderRuleCards：带不可覆盖优先级声明并逐张渲染，空数组返回空串', () => {
  const text = renderRuleCards(['回答先给结论', '代码注释用中文'])
  assert.ok(text.includes('记忆规则卡片'))
  assert.ok(text.includes('不可覆盖'))
  assert.ok(text.includes('一律以卡片为准'))
  assert.ok(text.includes('### 卡片 1\n回答先给结论'))
  assert.ok(text.includes('### 卡片 2\n代码注释用中文'))
  assert.equal(renderRuleCards([]), '')
})

test('renderPersona：底层声明常驻，卡片随人格进入渲染结果', () => {
  const without = renderPersona(persona, scope)
  assert.ok(without.includes(PERSONA_FLOOR_LINE))
  assert.equal(without.includes('记忆规则卡片'), false)

  const withCards = renderPersona({ ...persona, ruleCards: ['绝不伪造记忆', '先给结论'] }, scope)
  assert.ok(withCards.includes(PERSONA_FLOOR_LINE))
  assert.ok(withCards.indexOf('## 当前人格') < withCards.indexOf('记忆规则卡片'))
  assert.ok(withCards.includes('绝不伪造记忆'))
  assert.ok(withCards.includes('先给结论'))
})

test('旧库（v8，无 rule_cards 列）迁移到 v9 后默认空卡片且可写入', async (t) => {
  const db = await openTestDb(t)
  if (!db) return

  db.exec('DROP TABLE persona_state')
  db.exec(`CREATE TABLE persona_state (
    agent_id TEXT NOT NULL,
    workspace_id TEXT NOT NULL,
    name TEXT NOT NULL,
    age INTEGER NOT NULL DEFAULT 0,
    traits TEXT NOT NULL DEFAULT '{}',
    baseline_hash TEXT NOT NULL DEFAULT '',
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (agent_id, workspace_id)
  )`)
  db.run(
    `INSERT INTO persona_state (agent_id, workspace_id, name, age, traits, baseline_hash, updated_at)
     VALUES (?,?,?,?,?,?,?)`,
    ['lead', 'ws_cards', '旧人格', 12, '{"curiosity":0.7}', '', 1700000000000],
  )
  db.exec('PRAGMA user_version = 8')
  assert.equal(SCHEMA_VERSION, 9)
  assert.equal(readSchemaVersion(db), 8)

  const result = migrate(db)
  assert.deepEqual(result, { from: 8, to: 9 })
  assert.equal(readSchemaVersion(db), 9)

  const columns = db.all<{ name: string }>('PRAGMA table_info(persona_state)').map((column) => column.name)
  assert.ok(columns.includes('rule_cards'), '迁移后必须多出 rule_cards 列')

  const loaded = loadPersona(db, scope)
  assert.equal(loaded?.name, '旧人格')
  assert.deepEqual(loaded?.ruleCards, [])

  db.run('UPDATE persona_state SET rule_cards = ? WHERE agent_id = ? AND workspace_id = ?', [
    JSON.stringify(['迁移后可写']),
    'lead',
    'ws_cards',
  ])
  assert.deepEqual(loadPersona(db, scope)?.ruleCards, ['迁移后可写'])
})
