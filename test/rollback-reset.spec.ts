/**
 * 本地副本回退：保护快照、延迟派生库清理、拒绝重复回退/新快照。
 *
 * 运行中的 SQLite 文件被进程锁住，回退只替换受管文件并写标记，下次 boot 开库前由
 * applyPendingDerivedReset() 清库三件套并从 journal 全量重放。
 */

import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'

import {
  applyPendingDerivedReset,
  DERIVED_RESET_MARKER,
  hasPendingDerivedReset,
  SnapshotError,
  SnapshotEngine,
} from '../src/host/snapshot/engine.js'
import { snapshotFilesPath } from '../src/host/snapshot/manifest.js'
import { Journal } from '../src/shared/journal.js'
import { tempRoot } from './helpers/db.js'

const DEVICE = 'devRollback'
const JOURNAL_PATH = `journal/devices/${DEVICE}/2026-01-15.jsonl`
const BASE_LINE = '{"op":"entity.upsert","seq":1}\n'

test('rollback：创建保护快照、本地副本还原、延迟清理派生库，并拒绝重复回退/新快照', async (t) => {
  const root = await tempRoot(t, 'rollback-reset-')
  await mkdir(join(root, 'journal', 'devices', DEVICE), { recursive: true })
  const journalFile = join(root, JOURNAL_PATH)
  await writeFile(journalFile, BASE_LINE, 'utf8')

  const engine = new SnapshotEngine({
    root,
    deviceId: DEVICE,
    collectState: () => ({ agents: [] }),
  })
  const baseline = await engine.snapshot('manual')
  const snapshotId = baseline.manifest.snapshotId
  const listed = (await engine.history()).find((row) => row.snapshotId === snapshotId)
  assert.ok(listed, 'history() 应列出本地副本快照')
  assert.equal('commit' in (listed ?? {}), false, '纯本地快照无 commit 字段')
  assert.equal('pinned' in (listed ?? {}), false, '纯本地快照无 pinned 字段')
  assert.ok(existsSync(join(snapshotFilesPath(root, snapshotId), ...JOURNAL_PATH.split('/'))), '副本文件应存在')

  // 基线之后写新事件；再写模拟被进程占用的派生库文件。
  await writeFile(journalFile, `${BASE_LINE}{"op":"entity.upsert","seq":2}\n`, 'utf8')
  const dbFiles = ['memory.db', 'memory.db-wal', 'memory.db-shm']
  for (const name of dbFiles) await writeFile(join(root, name), 'derived')

  assert.equal(await hasPendingDerivedReset(root), false, '回退前不应有标记')
  const rolled = await engine.rollback(snapshotId)
  assert.equal(rolled.snapshotId, snapshotId)
  assert.ok(rolled.safetySnapshotId.length > 0, '回退前必须自动保存保护快照')
  assert.notEqual(rolled.safetySnapshotId, snapshotId, '保护快照应是新快照')

  const safety = await engine.history()
  const saved = safety.find((row) => row.snapshotId === rolled.safetySnapshotId)
  assert.ok(saved, '保护快照应出现在时间轴里')
  assert.equal(saved?.trigger, 'pre-rollback')
  // 保护快照保存的是回退前的数据（包含 seq:2）。
  const safetyJournal = await readFile(
    join(snapshotFilesPath(root, rolled.safetySnapshotId), ...JOURNAL_PATH.split('/')),
    'utf8',
  )
  assert.ok(safetyJournal.includes('"seq":2'), '保护快照应保存回退前的状态')

  // 1) 不删除仍被进程占用的派生库文件（Windows 下会 EBUSY）。
  for (const name of dbFiles) assert.equal(existsSync(join(root, name)), true, `${name} 应等到启动时再清理`)
  // 2) 标记已写下。
  assert.equal(existsSync(join(root, DERIVED_RESET_MARKER)), true, '应写下延迟清理标记')
  assert.equal(await hasPendingDerivedReset(root), true)
  // 3) 受管 journal 已回到基线内容。
  const reverted = await readFile(journalFile, 'utf8')
  assert.equal(reverted, BASE_LINE, '回退后受管 journal 应逐字节回到基线快照')
  assert.equal(reverted.includes('"seq":2'), false, '回退后不应含基线之后的事件')

  // 4) 重启生效前不许再拍快照，也不许再次回退。
  await assert.rejects(
    () => engine.capture('shutdown'),
    (error: unknown) => error instanceof SnapshotError && error.code === 'rollback-pending',
    '标记消费前 capture 应被 rollback-pending 拒绝',
  )
  await assert.rejects(
    () => engine.rollback(rolled.safetySnapshotId),
    (error: unknown) => error instanceof SnapshotError && error.code === 'rollback-pending',
    '标记消费前 rollback 应被 rollback-pending 拒绝',
  )

  // 5) 下次 boot 开库前的清理：三件套全部删除且 marker 被消费。
  assert.equal(await applyPendingDerivedReset(root), true, '首次应执行清理')
  for (const name of dbFiles) assert.equal(existsSync(join(root, name)), false, `${name} 应被清理`)
  assert.equal(existsSync(join(root, DERIVED_RESET_MARKER)), false, '标记应被消费')
  assert.equal(await applyPendingDerivedReset(root), false, '幂等：无标记时返回 false')

  // 6) 清理后引擎恢复正常拍摄；滑窗保留仍有效。
  const after = await engine.snapshot('manual')
  assert.ok(after.manifest.snapshotId.length > 0)
})

test('applyPendingDerivedReset：没有标记时完全不碰已有派生库', async (t) => {
  const root = await tempRoot(t, 'rollback-nomarker-')
  await writeFile(join(root, 'memory.db'), 'keep')
  assert.equal(await applyPendingDerivedReset(root), false)
  assert.equal(existsSync(join(root, 'memory.db')), true, '无标记时不得删除 memory.db')
})

test('rollback：写闸门内追加截断墓碑不会自己等自己而死锁', async (t) => {
  const root = await tempRoot(t, 'rollback-journal-')
  await mkdir(join(root, 'journal', 'devices', DEVICE), { recursive: true })
  const journal = new Journal({ root, deviceId: DEVICE })
  await journal.open()
  const engine = new SnapshotEngine({
    root,
    deviceId: DEVICE,
    journal,
    collectState: () => ({ agents: [] }),
  })
  const baseline = await engine.snapshot('manual')
  const rolled = await Promise.race([
    engine.rollback(baseline.manifest.snapshotId),
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error('rollback 超过 1.5 秒仍未返回')), 1500)),
  ])
  assert.equal(rolled.snapshotId, baseline.manifest.snapshotId)
  const records = await journal.readMerged()
  const tombstone = records.find((record) => record.op === 'journal.truncate')
  assert.ok(tombstone, '回退必须在 journal 里留下截断墓碑')
  assert.equal(tombstone.truncateSeq, 0)
})
