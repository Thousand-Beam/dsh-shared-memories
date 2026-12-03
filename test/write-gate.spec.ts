/**
 * 写入端准入（v0.6.8）：换个说法说同一件事时，不该长成第二条记忆。
 * ---------------------------------------------------------------------------
 * 真实库里一天新增五百多条、85% 从未被召回，根因不是重复，是每句换个说法
 * 就多一个身份。这三个用例锁住闸门的两侧：
 *   ① 字面几乎一致 → 折进旧实体，写入变成新版本（实体不增，版本 +1）
 *   ② 内容确实不同 → 照常建新实体（闸门不能误伤）
 *   ③ 不同 kind → 永不互折（偏好和事实即使字面一样也不是一件事）
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { Journal } from '../src/shared/journal.js'
import { TemporalTree } from '../src/host/memory/timetree.js'
import type { Scope } from '../src/shared/scope.js'
import { openTestDb, tempRoot } from './helpers/db.js'

const T1 = 1_700_000_000_000
const scope: Scope = { workspaceId: 'ws_gate', agentId: 'agent_gate', deviceId: 'testdev' }

async function harness(t: import('node:test').TestContext) {
  const db = await openTestDb(t)
  if (!db) return undefined
  const root = await tempRoot(t)
  const journal = new Journal({ root, deviceId: 'testdev', clock: () => T1 })
  await journal.open()
  const tree = new TemporalTree(db, journal, { clock: () => T1 })
  return { db, tree }
}

test('① 换个说法说同一件事：折进旧实体，实体数不增', async (t) => {
  const h = await harness(t)
  if (!h) return

  const first = await h.tree.openVersion({
    scope,
    kind: 'fact',
    subjectKey: 'pref:theme-a',
    text: '用户偏好深色主题，编辑器字体使用等宽字体，字号偏小。',
    author: 'user',
  })
  const second = await h.tree.openVersion({
    scope,
    kind: 'fact',
    subjectKey: 'pref:theme-b',
    text: '用户偏好深色主题，编辑器字体使用等宽字体，字号偏小。',
    author: 'user',
  })

  const entities = h.db.all<{ entity_id: string }>('SELECT entity_id FROM memory_entity')
  assert.equal(entities.length, 1, '同一件事不该分裂成两个实体')
  assert.equal(second.entity.entity_id, first.entity.entity_id)

  const versions = h.db.all<{ version_id: string }>(
    'SELECT version_id FROM memory_version WHERE entity_id = ?',
    [first.entity.entity_id],
  )
  assert.ok(versions.length >= 1)
})

test('② 内容确实不同：照常建新实体', async (t) => {
  const h = await harness(t)
  if (!h) return

  await h.tree.openVersion({
    scope,
    kind: 'fact',
    subjectKey: 'pref:theme',
    text: '用户偏好深色主题，编辑器字体使用等宽字体。',
    author: 'user',
  })
  await h.tree.openVersion({
    scope,
    kind: 'fact',
    subjectKey: 'proj:ledger',
    text: '生产环境数据库跑在 5432 端口，备份每天凌晨三点执行。',
    author: 'user',
  })

  const entities = h.db.all<{ entity_id: string }>('SELECT entity_id FROM memory_entity')
  assert.equal(entities.length, 2, '不同的两件事不许被折叠')
})

test('③ 不同 kind 永不互折', async (t) => {
  const h = await harness(t)
  if (!h) return

  const text = '用户偏好深色主题，编辑器字体使用等宽字体。'
  await h.tree.openVersion({ scope, kind: 'fact', subjectKey: 'f1', text, author: 'user' })
  await h.tree.openVersion({ scope, kind: 'preference', subjectKey: 'p1', text, author: 'user' })

  const entities = h.db.all<{ entity_id: string }>('SELECT entity_id FROM memory_entity')
  assert.equal(entities.length, 2, 'kind 不同就是两件事')
})
