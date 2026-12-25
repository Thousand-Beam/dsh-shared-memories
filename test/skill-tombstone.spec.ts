/**
 * 技能墓碑（skill tombstone）—— v0.6.7
 * ---------------------------------------------------------------------------
 * 钉的是外部报告 S6 / S1 两条：
 *
 *   S6：agent_skill 是"有效绑定"表，删除 = 删行 = 这个人从来没挂过这个技能。
 *       于是回灌时本机"没有任何一行比快照新"，旧快照里的技能被原样插回来 ——
 *       用户撤销过的工具权限会自己长回来，全程无报错。
 *   S1：v0.6.6 的守卫是"整块跳过"（本机有任何一行更新就整条不动），
 *       代价是别的设备新加的技能也被一起丢掉。
 *
 * 修法：
 *   ① 删除写墓碑（skill_tombstone.at = 死亡时刻），回灌时墓碑 > capturedAt → 不许复活；
 *   ② 守卫下沉到逐条：谁的 updated_at 更新谁就赢，不再整块跳过；
 *   ③ 重新 bind 清掉墓碑（用户主动加回来的东西，旧快照不许再拿墓碑挡它）。
 *
 * 用例：
 *   ① 删除后旧快照不许复活（S6 的红）
 *   ② 逐条守卫：本机新行不被改写，同时别的设备新加的技能仍然进来（S1）
 *   ③ 比墓碑更新的快照可以重新开启技能（多设备漫游要靠它）
 *   ④ bind 清墓碑
 */

import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'

import { SkillRegistry } from '../src/host/memory/skill-registry.js'
import { rehydrateSkillsFromRepo } from '../src/host/memory/rehydrate/skill-rehydrate.js'
import { openTestDb, tempRoot } from './helpers/db.js'

const AGENT = 'agent-1'
const WORKSPACE = 'ws-1'
const DEVICE = 'dev-a'
const SCOPE = { workspaceId: WORKSPACE, agentId: AGENT }

interface Fixture {
  readonly db: NonNullable<Awaited<ReturnType<typeof openTestDb>>>
  readonly root: string
  readonly registry: SkillRegistry
  setClock(at: number): void
}

async function fixture(t: TestContext, clockAt = 2000): Promise<Fixture | undefined> {
  const db = await openTestDb(t)
  if (!db) return undefined
  const root = await tempRoot(t, 'skill-tombstone-')
  let now = clockAt
  const registry = new SkillRegistry({ db, clock: () => now })
  return { db, root, registry, setClock: (at) => { now = at } }
}

async function seedSnapshot(root: string, skills: { skillId: string; enabled?: boolean }[]): Promise<void> {
  await mkdir(join(root, 'state', DEVICE), { recursive: true })
  await writeFile(
    join(root, 'state', DEVICE, 'skills.json'),
    JSON.stringify({
      version: 1,
      device: DEVICE,
      agents: [{ agentId: AGENT, workspaceIds: [WORKSPACE], skills }],
    }),
    'utf8',
  )
}

function bindingRows(f: Fixture): { skill_id: string; updated_at: number }[] {
  return f.db.all<{ skill_id: string; updated_at: number }>(
    `SELECT skill_id, updated_at FROM agent_skill WHERE agent_id = ? AND workspace_id = ? ORDER BY skill_id`,
    [AGENT, WORKSPACE],
  )
}

function tombstoneRows(f: Fixture): { skill_id: string; at: number }[] {
  return f.db.all<{ skill_id: string; at: number }>(
    `SELECT skill_id, at FROM skill_tombstone WHERE agent_id = ? AND workspace_id = ? ORDER BY skill_id`,
    [AGENT, WORKSPACE],
  )
}

test('① 删除后旧快照不许复活（S6）', async (t) => {
  const f = await fixture(t, 1000)
  if (!f) return t.skip('node:sqlite 不可用')
  await f.registry.bind(SCOPE, { skillId: 'code-exec' })

  f.setClock(2000)
  await f.registry.unbind(SCOPE, 'code-exec')
  assert.deepEqual(tombstoneRows(f).map((r) => r.at), [2000], '删除必须留墓碑，记死亡时刻')

  // 别的设备在 t=1000 抓的快照里还有这个技能。
  await seedSnapshot(f.root, [{ skillId: 'code-exec' }])
  const r = await rehydrateSkillsFromRepo({ db: f.db, root: f.root, capturedAt: 1000 })

  assert.deepEqual(bindingRows(f), [], '撤销过的技能不许自己长回来')
  assert.equal(r.skipped, 1, '被墓碑挡下的条数要能数出来')
})

test('② 逐条守卫：本机新行不被改写，别的设备新加的仍进来（S1）', async (t) => {
  const f = await fixture(t, 2000)
  if (!f) return t.skip('node:sqlite 不可用')
  await f.registry.bind(SCOPE, { skillId: 'code-exec' })

  // 快照更旧，且清单里多一个本机没有的 web-search。
  await seedSnapshot(f.root, [{ skillId: 'code-exec' }, { skillId: 'web-search' }])
  const r = await rehydrateSkillsFromRepo({ db: f.db, root: f.root, capturedAt: 800 })

  const rows = bindingRows(f)
  assert.deepEqual(rows.map((x) => x.skill_id), ['code-exec', 'web-search'], '不是整块跳过')
  assert.equal(rows[0]?.updated_at, 2000, '本机的行时间戳不许被快照盖掉')
  assert.equal(rows[1]?.updated_at, 800, '新增行用快照时刻，不是 now')
  assert.equal(r.skipped, 1)
})

test('③ 比墓碑更新的快照可以重新开启技能', async (t) => {
  const f = await fixture(t, 1000)
  if (!f) return t.skip('node:sqlite 不可用')
  await f.registry.bind(SCOPE, { skillId: 'code-exec' })
  f.setClock(2000)
  await f.registry.unbind(SCOPE, 'code-exec')

  // 另一台设备在 t=3000 重新开启了它，并抓了快照。
  await seedSnapshot(f.root, [{ skillId: 'code-exec' }])
  const r = await rehydrateSkillsFromRepo({ db: f.db, root: f.root, capturedAt: 3000 })

  assert.deepEqual(bindingRows(f).map((x) => x.skill_id), ['code-exec'])
  assert.equal(bindingRows(f)[0]?.updated_at, 3000)
  assert.equal(r.skipped, 0)
  assert.deepEqual(tombstoneRows(f), [], '生效后墓碑该被清掉')
})

test('④ 用户重新 bind 会清墓碑', async (t) => {
  const f = await fixture(t, 1000)
  if (!f) return t.skip('node:sqlite 不可用')
  await f.registry.bind(SCOPE, { skillId: 'code-exec' })
  f.setClock(2000)
  await f.registry.unbind(SCOPE, 'code-exec')
  assert.equal(tombstoneRows(f).length, 1)

  f.setClock(3000)
  await f.registry.bind(SCOPE, { skillId: 'code-exec' })
  assert.deepEqual(tombstoneRows(f), [], '主动加回来就不该再有墓碑')
})
