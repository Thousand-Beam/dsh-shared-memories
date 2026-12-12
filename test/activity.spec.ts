/**
 * 跨设备活动日志（v0.6.11）：每台设备的动作按设备分片落成 ndjson，跟着仓库同步。
 * 这里锁三件事：
 *   ① 两台设备的条目能被合并读到，且按时间倒序；
 *   ② device 过滤只留目标设备，limit 截断生效；
 *   ③ 半行（写入时被 kill）不会让整份日志读不出来。
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { appendFile, mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { appendActivity, readActivity, activityFile } from '../src/host/snapshot/activity.js'

const T = 1_700_000_000_000

test('活动日志：合并多设备读数、设备过滤与半行容错', async () => {
  const root = await mkdtemp(join(tmpdir(), 'sm-activity-'))

  await appendActivity(root, { ts: T, device: 'QS-NB', kind: 'snapshot', snapshotId: 's-nb', files: 12 })
  await appendActivity(root, { ts: T + 1000, device: 'QS-DT', kind: 'snapshot', snapshotId: 's-dt', files: 30 })
  await appendActivity(root, { ts: T + 2000, device: 'QS-NB', kind: 'push', detail: 'origin/main' })

  const all = await readActivity(root, { limit: 10 })
  assert.equal(all.length, 3)
  assert.deepEqual(
    all.map((entry) => entry.kind),
    ['push', 'snapshot', 'snapshot'],
  )
  assert.equal(all[1]?.device, 'QS-DT')

  const onlyDt = await readActivity(root, { limit: 10, device: 'QS-DT' })
  assert.equal(onlyDt.length, 1)
  assert.equal(onlyDt[0]?.snapshotId, 's-dt')

  const limited = await readActivity(root, { limit: 1 })
  assert.equal(limited.length, 1)

  // 半行：模拟写入中途被 kill，剩下的半截 JSON 不能让整月文件读失败。
  const file = activityFile(root, 'QS-NB', T)
  await mkdir(join(root, 'log', 'devices', 'QS-NB'), { recursive: true })
  await appendFile(file, '{"ts":1700000003,"device":"QS-NB","kind":"sna', 'utf8')
  const after = await readActivity(root, { limit: 10 })
  assert.equal(after.length, 3, '半行被跳过，其余条目仍然可读')

  // 写失败不抛：拿一个普通文件当仓库根，mkdir 会报 ENOTDIR，只返回 false。
  const blocker = join(root, 'not-a-dir')
  await writeFile(blocker, 'x', 'utf8')
  const ok = await appendActivity(blocker, { ts: T, device: 'QS-NB', kind: 'note' })
  assert.equal(ok, false)
})
