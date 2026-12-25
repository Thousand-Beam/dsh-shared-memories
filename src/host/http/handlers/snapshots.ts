/**
 * dsh-shared-memories — 快照列表、固定与回退（/snapshots、/snapshots/pin、/snapshots/rollback）
 */

import type { SnapshotNode } from '../../../shared/console-api.js'
import type { MemoriesApiDeps, RequestContext, RouteDefinition } from '../deps.js'
import { ok, readJson, reqStr, sendJson } from '../respond.js'

async function listSnapshots(deps: MemoriesApiDeps): Promise<SnapshotNode[]> {
  const engine = deps.snapshots()
  if (!engine) return []
  const history = await engine.history()
  return history.map((entry) => ({
    snapshotId: entry.snapshotId,
    createdAt: entry.createdAt,
    device: entry.device,
    trigger: entry.trigger,
    commit: entry.commit,
    tag: `snap/${entry.snapshotId}`,
    pinned: entry.pinned,
    summary: entry.summary,
    files: entry.files,
    bytes: entry.bytes,
  }))
}

async function handleListSnapshots({ res, deps }: RequestContext): Promise<void> {
  return sendJson(res, 200, ok(await listSnapshots(deps)))
}

async function handleSnapshotPin({ req, res, deps }: RequestContext): Promise<void> {
  // D-21：pin 是写操作（改 pinned 状态），恢复期禁止——与 RestoreEngine 并发读写会污染快照簿记。
  deps.barrier.assertWritable('snapshot-pin')
  const body = await readJson(req)
  const snapshotId = reqStr(body, 'snapshotId')
  const pinned = body.pinned === true
  await deps.snapshots()?.setPinned(snapshotId, pinned)
  return sendJson(res, 200, ok({ snapshotId, pinned }))
}

async function handleSnapshotRollback({ req, res, deps }: RequestContext): Promise<void> {
  // D-21：回退在恢复期禁止——revert 提交 + 清派生库 + 写墓碑，必须等 restoreOnBoot 完成后才安全。
  deps.barrier.assertWritable('snapshot-rollback')
  const body = await readJson(req)
  const snapshotId = reqStr(body, 'snapshotId')
  const rolled = await deps.snapshots()?.rollback(snapshotId)
  // 诚实告知：派生库已被删（强制下次冷启动全量重放），当前进程重启前仍使用内存里的旧库。
  return sendJson(res, 200, ok({
    snapshotId,
    commit: rolled?.commit ?? '',
    note: '工作树已回退并生成 revert 提交；派生库（memory.db）已清空，重启插件后从 journal 全量重建到回退点（重启前当前进程仍展示回退前的数据）。',
  }))
}

const snapshotsRoutes: RouteDefinition[] = [
  { method: 'GET', path: '/snapshots', handle: handleListSnapshots },
  { method: 'POST', path: '/snapshots/pin', handle: handleSnapshotPin },
  { method: 'POST', path: '/snapshots/rollback', handle: handleSnapshotRollback },
]

export { snapshotsRoutes }
