/**
 * rollback 后派生库的延迟清理（Windows EBUSY 修复）。
 *
 * 运行中的 SQLite 文件被进程锁住，旧实现在 rollback() 里直接 rm memory.db，
 * Windows 实测抛 EBUSY 让接口 500。现在 rollback 只写标记 + 拒绝再拍新快照，
 * 下次 boot 开库前由 applyPendingDerivedReset() 清库三件套并从 journal 全量重放。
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
import { ExecGitRunner } from '../src/host/snapshot/git.js'
import { tempRoot } from './helpers/db.js'

const DEVICE = 'devRollback'
const JOURNAL_PATH = `journal/devices/${DEVICE}/2026-01-15.jsonl`
const BASE_LINE = '{"op":"entity.upsert","seq":1}\n'

test('rollback：写延迟清理标记、不删打开的库、拒绝新快照；启动清理后恢复可拍', async (t) => {
  const root = await tempRoot(t, 'rollback-reset-')
  await mkdir(join(root, 'journal', 'devices', DEVICE), { recursive: true })
  const journalFile = join(root, JOURNAL_PATH)
  await writeFile(journalFile, BASE_LINE, 'utf8')

  const engine = new SnapshotEngine({
    root,
    deviceId: DEVICE,
    git: new ExecGitRunner({ cwd: root }),
    collectState: () => ({ agents: [] }),
  })
  const baseline = await engine.snapshot('manual')
  const snapshotId = baseline.manifest.snapshotId
  // amend 会换掉 commit sha：对外返回的 manifest.commit 与时间轴必须跟标签实际指向一致。
  assert.equal(baseline.manifest.commit, baseline.commit, 'snapshot() 返回的 manifest.commit 应等于最终 commit')
  const listed = (await engine.history()).find((row) => row.snapshotId === snapshotId)
  assert.equal(listed?.commit, baseline.commit, 'history() 的 commit 应为标签实际指向的 commit')

  // 基线之后的新事件 + 模拟正在被进程占用的派生库文件。
  await writeFile(journalFile, `${BASE_LINE}{"op":"entity.upsert","seq":2}\n`, 'utf8')
  const dbFiles = ['memory.db', 'memory.db-wal', 'memory.db-shm']
  for (const name of dbFiles) await writeFile(join(root, name), 'derived')

  assert.equal(await hasPendingDerivedReset(root), false, '回退前不应有标记')
  const rolled = await engine.rollback(snapshotId)
  assert.ok(rolled.commit.length >= 7, '回退必须留下 revert commit')

  // 1) 不再当场 unlink（Windows 上那一步会 EBUSY），库文件原样保留
  for (const name of dbFiles) assert.equal(existsSync(join(root, name)), true, `${name} 应等到启动时再清理`)
  // 2) 标记已写下，且没有被提交进回退 commit（工作区 untracked）
  assert.equal(existsSync(join(root, DERIVED_RESET_MARKER)), true, '应写下延迟清理标记')
  assert.equal(await hasPendingDerivedReset(root), true)
  // 3) 工作树里的 journal 确实回到基线（新事件被 checkout 掉）
  const reverted = await readFile(journalFile, 'utf8')
  assert.equal(reverted.includes('"seq":2'), false, '回退后工作区 journal 不应含基线之后的事件')

  // 4) 重启生效前不许再拍快照，否则关机快照会把内存里的旧库状态写回来
  await assert.rejects(
    () => engine.capture('shutdown'),
    (error: unknown) => error instanceof SnapshotError && error.code === 'rollback-pending',
    '标记消费前 capture 应被 rollback-pending 拒绝',
  )

  // 5) 下次 boot 开库前的清理：三件套全部删除且 marker 被消费
  assert.equal(await applyPendingDerivedReset(root), true, '首次应执行清理')
  for (const name of dbFiles) assert.equal(existsSync(join(root, name)), false, `${name} 应被清理`)
  assert.equal(existsSync(join(root, DERIVED_RESET_MARKER)), false, '标记应被消费')
  assert.equal(await applyPendingDerivedReset(root), false, '幂等：无标记时返回 false')

  // 6) 清理后引擎恢复正常拍摄
  const after = await engine.snapshot('manual')
  assert.equal(after.commit.length >= 7, true)
})

test('applyPendingDerivedReset：没有标记时完全不碰已有派生库', async (t) => {
  const root = await tempRoot(t, 'rollback-nomarker-')
  await writeFile(join(root, 'memory.db'), 'keep')
  assert.equal(await applyPendingDerivedReset(root), false)
  assert.equal(existsSync(join(root, 'memory.db')), true, '无标记时不得删除 memory.db')
})
