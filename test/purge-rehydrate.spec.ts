/**
 * 销毁墓碑 × 四条状态回灌 —— v0.6.7（外部报告 S5）
 * ---------------------------------------------------------------------------
 * restore 的 journal 重放本来就有 purged 状态机，但它是**内存里的一份 Map**，
 * 只约束重放本身；四条状态回灌（persona / skills / user-profile / identity）
 * 拿不到它。于是这条链成立：
 *
 *   用户销毁 Agent → 重启 → 冷启动回灌读了旧快照 → 已销毁的人格、会话绑定
 *   被重新插回 SQLite → Agent 下拉框里那个"删掉的"又回来了。
 *
 * 修法：purge 时把时刻写进 agent_tombstone，回灌时把 purgedAt 回调传下去，
 * capturedAt < purgeAt 的条目跳过（并计数）。
 *
 * 用例：
 *   ① 销毁后旧快照不许插回人格；
 *   ② 快照晚于销毁 → 正常回灌（用户后来又重建了同名 Agent 的情况）；
 *   ③ 身份绑定同构。
 */

import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'

import { rehydratePersonaFromRepo } from '../src/host/memory/rehydrate/persona-rehydrate.js'
import { rehydratePersonaIdentitiesFromRepo } from '../src/host/memory/rehydrate/persona-identity-rehydrate.js'
import { openTestDb, tempRoot } from './helpers/db.js'

const AGENT = 'agent-1'
const WORKSPACE = 'ws-1'
const DEVICE = 'dev-a'

interface Fixture {
  readonly db: NonNullable<Awaited<ReturnType<typeof openTestDb>>>
  readonly root: string
}

async function fixture(t: TestContext, tag: string): Promise<Fixture | undefined> {
  const db = await openTestDb(t)
  if (!db) return undefined
  const root = await tempRoot(t, `purge-rehydrate-${tag}-`)
  await mkdir(join(root, 'state', DEVICE), { recursive: true })
  await mkdir(join(root, 'persona'), { recursive: true })
  return { db, root }
}

async function seedPersonaSnapshot(root: string, name: string): Promise<void> {
  await writeFile(
    join(root, 'state', DEVICE, 'agents.json'),
    JSON.stringify({
      version: 1,
      device: DEVICE,
      agents: [{ agentId: AGENT, workspaceIds: [WORKSPACE], hasPersona: true }],
    }),
    'utf8',
  )
  await writeFile(
    join(root, 'persona', `${AGENT}.json`),
    JSON.stringify({ name, age: 10, traits: {}, baselineHash: 'h-snap' }),
    'utf8',
  )
}

function personaRows(f: Fixture): { agent_id: string; name: string }[] {
  return f.db.all<{ agent_id: string; name: string }>(
    `SELECT agent_id, name FROM persona_state WHERE agent_id = ? AND workspace_id = ?`,
    [AGENT, WORKSPACE],
  )
}

test('① 销毁后，旧快照不许把人格插回来（S5）', async (t) => {
  const f = await fixture(t, 'persona-old')
  if (!f) return t.skip('node:sqlite 不可用')
  await seedPersonaSnapshot(f.root, '已销毁的 alice')

  const r = await rehydratePersonaFromRepo({
    db: f.db,
    root: f.root,
    capturedAt: 1000,
    purgedAt: (ws, aid) => (ws === WORKSPACE && aid === AGENT ? 2000 : undefined),
  })

  assert.deepEqual(personaRows(f), [], '销毁之后再冷启动也不许复活')
  assert.ok(r.skipped >= 1, '跳过条数要能数出来')
})

test('② 快照晚于销毁时刻 → 正常回灌', async (t) => {
  const f = await fixture(t, 'persona-new')
  if (!f) return t.skip('node:sqlite 不可用')
  await seedPersonaSnapshot(f.root, '重建的 alice')

  const r = await rehydratePersonaFromRepo({
    db: f.db,
    root: f.root,
    capturedAt: 3000,
    purgedAt: (ws, aid) => (ws === WORKSPACE && aid === AGENT ? 2000 : undefined),
  })

  assert.deepEqual(personaRows(f).map((x) => x.name), ['重建的 alice'])
  assert.equal(r.skipped, 0)
})

test('③ 身份绑定同构：销毁后旧快照不许把会话认回去', async (t) => {
  const f = await fixture(t, 'identity')
  if (!f) return t.skip('node:sqlite 不可用')
  await writeFile(
    join(f.root, 'state', DEVICE, 'persona-identity.json'),
    JSON.stringify({
      version: 1,
      device: DEVICE,
      identities: [{ agentId: AGENT, workspaceId: WORKSPACE, personaId: 'persona-dead', lastSeenAt: 900 }],
    }),
    'utf8',
  )

  const blocked = await rehydratePersonaIdentitiesFromRepo({
    db: f.db,
    root: f.root,
    capturedAt: 1000,
    purgedAt: (ws, aid) => (ws === WORKSPACE && aid === AGENT ? 2000 : undefined),
  })
  assert.equal(blocked.identities, 0, '销毁后不许重建绑定')
  assert.equal(blocked.skipped, 1)
  assert.equal(f.db.all('SELECT 1 FROM persona_identity').length, 0)
})

test('④ 身份绑定：快照晚于销毁 → 回灌生效', async (t) => {
  const f = await fixture(t, 'identity-new')
  if (!f) return t.skip('node:sqlite 不可用')
  await writeFile(
    join(f.root, 'state', DEVICE, 'persona-identity.json'),
    JSON.stringify({
      version: 1,
      device: DEVICE,
      identities: [{ agentId: AGENT, workspaceId: WORKSPACE, personaId: 'persona-reborn', lastSeenAt: 2500 }],
    }),
    'utf8',
  )

  const ok = await rehydratePersonaIdentitiesFromRepo({
    db: f.db,
    root: f.root,
    capturedAt: 3000,
    purgedAt: (ws, aid) => (ws === WORKSPACE && aid === AGENT ? 2000 : undefined),
  })
  assert.equal(ok.skipped, 0)
  const row = f.db.one<{ persona_id: string }>('SELECT persona_id FROM persona_identity WHERE agent_id = ?', [AGENT])
  assert.equal(row?.persona_id, 'persona-reborn')
})
