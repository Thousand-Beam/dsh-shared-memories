/**
 * 本地副本快照：清单与副本一致、副本被篡改/缺失时拒绝回退。
 * ---------------------------------------------------------------------------
 * 纯本地模式不再依赖 Git：每个快照 = snapshots/<id>/files/ 的真实副本 + 带 sha256 的清单。
 * 两条防线：
 *   ① 写端：capture 与 commit 之间消失的文件不得留在清单与结果里；
 *   ② 读端：副本字节被改动或缺失时整机降级，绝不拿被污染的数据回放。
 */

import assert from 'node:assert/strict'
import { access, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'

import { Journal } from '../src/shared/journal.js'
import { RestoreBarrier } from '../src/host/snapshot/barrier.js'
import { SnapshotEngine } from '../src/host/snapshot/engine.js'
import { readManifest, snapshotFilesPath } from '../src/host/snapshot/manifest.js'
import { RestoreEngine } from '../src/host/snapshot/restore.js'
import { openTestDb, tempRoot } from './helpers/db.js'

const NOW = Date.UTC(2026, 0, 15, 3, 0, 0)
const DEVICE = 'devDrift'
const JOURNAL_PATH = `journal/devices/${DEVICE}/2026-01-15.jsonl`

/** 造一份最小的数据根：一个 journal 文件 + 一个本地副本快照引擎。 */
async function makeEngine(t: Parameters<typeof tempRoot>[0]) {
  const root = await tempRoot(t, 'local-snap-')
  await mkdir(join(root, 'journal', 'devices', DEVICE), { recursive: true })
  await writeFile(join(root, JOURNAL_PATH), '{"op":"entity.upsert","seq":1}\n', 'utf8')
  const warnings: string[] = []
  const engine = new SnapshotEngine({
    root,
    deviceId: DEVICE,
    clock: () => NOW,
    collectState: () => ({ agents: [] }),
    onWarn: (message) => warnings.push(message),
  })
  return { root, engine, warnings }
}

test('写端：capture 之后消失的文件不会留在清单与副本里', async (t) => {
  const { root, engine, warnings } = await makeEngine(t)
  const manifest = await engine.capture('manual')
  assert.ok(manifest.files.some((file) => file.path === JOURNAL_PATH), 'capture 应扫到 journal 文件')

  // 模拟 capture 与 commit 之间文件被删 / 轮转。
  await rm(join(root, JOURNAL_PATH))
  const committed = await engine.commit(manifest)
  assert.ok(!committed.files.some((file) => file.path === JOURNAL_PATH), '清单必须剔除已消失文件')
  assert.ok(warnings.some((message) => message.includes('已从清单剔除')), `应告警剔除文件：${JSON.stringify(warnings)}`)

  const stored = await readManifest(root, committed.snapshotId)
  assert.ok(!stored.files.some((file) => file.path === JOURNAL_PATH), '落盘清单也不得包含缺失文件')
  if (stored.files.length > 0) await access(join(snapshotFilesPath(root, stored.snapshotId), stored.files[0]!.path))
})

test('读端：副本字节被篡改时拒绝回退并降级，工作区文件不被覆盖', async (t) => {
  const { root, engine, warnings: engineWarnings } = await makeEngine(t)
  const snapshot = await engine.snapshot('manual')
  assert.equal(engineWarnings.length, 0, '正常快照不该有告警')
  assert.ok((await engine.history()).length === 1, 'history 应列出本地副本快照')

  // 篡改快照文件副本，工作区原件保持完好。
  const payload = join(snapshotFilesPath(root, snapshot.manifest.snapshotId), JOURNAL_PATH)
  await writeFile(payload, '{"op":"entity.upsert","seq":999,"tampered":true}\n', 'utf8')
  const original = await readFile(join(root, JOURNAL_PATH), 'utf8')

  const db = await openTestDb(t)
  if (!db) return
  const restoreWarnings: string[] = []
  const restore = new RestoreEngine({
    root,
    db,
    journal: new Journal({ root, deviceId: DEVICE }),
    barrier: new RestoreBarrier(),
    onWarn: (message) => restoreWarnings.push(message),
  })
  const outcome = await restore.restoreOnBoot()
  assert.equal(outcome.status, 'degraded')
  assert.equal(outcome.code, 'snapshot-corrupt')
  assert.equal(await readFile(join(root, JOURNAL_PATH), 'utf8'), original, '被篡改的副本绝不能覆盖工作区')
  assert.ok(restoreWarnings.length > 0, '应留下告警说明快照损坏')
})

test('读端：副本文件缺失时拒绝回退并降级', async (t) => {
  const { root, engine } = await makeEngine(t)
  const snapshot = await engine.snapshot('manual')
  const payload = join(snapshotFilesPath(root, snapshot.manifest.snapshotId), JOURNAL_PATH)
  await rm(payload)

  const db = await openTestDb(t)
  if (!db) return
  const restore = new RestoreEngine({
    root,
    db,
    journal: new Journal({ root, deviceId: DEVICE }),
    barrier: new RestoreBarrier(),
  })
  const outcome = await restore.restoreOnBoot()
  assert.equal(outcome.status, 'degraded')
  assert.equal(outcome.code, 'snapshot-file-missing')
})

test('读端：旧快照清单损坏时仍使用最新完好快照启动，不被旧坏数据拖垮', async (t) => {
  const { root, engine } = await makeEngine(t)
  const good = await engine.snapshot('manual')
  const brokenDir = join(root, 'snapshots', '20200101T000000Z-old')
  await mkdir(join(brokenDir, 'files'), { recursive: true })
  await writeFile(join(brokenDir, 'manifest.json'), '{ not-json', 'utf8')

  const db = await openTestDb(t)
  if (!db) return
  const warnings: string[] = []
  const restore = new RestoreEngine({
    root,
    db,
    journal: new Journal({ root, deviceId: DEVICE }),
    barrier: new RestoreBarrier(),
    onWarn: (message) => warnings.push(message),
  })
  const outcome = await restore.restoreOnBoot()
  assert.equal(outcome.status, 'ready')
  assert.equal(outcome.snapshotId, good.manifest.snapshotId)
  assert.ok(warnings.some((message) => message.includes('跳过清单损坏')))
})

test('读端：所有候选快照清单都损坏时仍进入降级，不当作首次启动', async (t) => {
  const { root, engine } = await makeEngine(t)
  const broken = await engine.snapshot('manual')
  await writeFile(join(root, 'snapshots', broken.manifest.snapshotId, 'manifest.json'), '{ not-json', 'utf8')

  const db = await openTestDb(t)
  if (!db) return
  const restore = new RestoreEngine({
    root,
    db,
    journal: new Journal({ root, deviceId: DEVICE }),
    barrier: new RestoreBarrier(),
  })
  const outcome = await restore.restoreOnBoot()
  assert.equal(outcome.status, 'degraded')
  assert.equal(outcome.code, 'manifest-corrupt')
})

test('读端：清单条目字段残缺按快照损坏处理，不抛未捕获的 TypeError', async (t) => {
  const { root, engine } = await makeEngine(t)
  const broken = await engine.snapshot('manual')
  const file = join(root, 'snapshots', broken.manifest.snapshotId, 'manifest.json')
  const manifest = JSON.parse(await readFile(file, 'utf8')) as { files: unknown[] }
  manifest.files = [{ path: 12 }]
  await writeFile(file, JSON.stringify(manifest), 'utf8')

  const db = await openTestDb(t)
  if (!db) return
  const restore = new RestoreEngine({
    root,
    db,
    journal: new Journal({ root, deviceId: DEVICE }),
    barrier: new RestoreBarrier(),
  })
  const outcome = await restore.restoreOnBoot()
  assert.equal(outcome.status, 'degraded')
  assert.equal(outcome.code, 'snapshot-corrupt')
})
