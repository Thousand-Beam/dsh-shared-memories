/**
 * dsh-shared-memories — 本地副本快照列表与回退（/snapshots、/snapshots/rollback）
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
    summary: entry.summary,
    files: entry.files,
    bytes: entry.bytes,
  }))
}

async function handleListSnapshots({ res, deps }: RequestContext): Promise<void> {
  return sendJson(res, 200, ok(await listSnapshots(deps)))
}

async function handleSnapshotRollback({ req, res, deps }: RequestContext): Promise<void> {
  // 回退在恢复期禁止——替换副本目录 + 清派生库 + 写墓碑，必须等 restoreOnBoot 完成后才安全。
  deps.barrier.assertWritable('snapshot-rollback')
  const body = await readJson(req)
  const snapshotId = reqStr(body, 'snapshotId')
  const rolled = await deps.snapshots()?.rollback(snapshotId)
  // 诚实告知：回退已经落盘，派生库的清理标记也已写下；下次启动开库前会删库并全量重放。
  // 当前进程重启前仍使用内存里的旧库，这期间不再允许拍新快照（防止旧状态被写回）。
  return sendJson(res, 200, ok({
    snapshotId,
    safetySnapshotId: rolled?.safetySnapshotId ?? '',
    note: '本机资料已回退到所选快照（回退前已自动保存一个保护快照）；重启 DSH 后会清理派生库并从 journal 全量重建到回退点。重启前当前进程仍展示回退前的数据，且暂停新快照。',
  }))
}

const snapshotsRoutes: RouteDefinition[] = [
  { method: 'GET', path: '/snapshots', handle: handleListSnapshots },
  { method: 'POST', path: '/snapshots/rollback', handle: handleSnapshotRollback },
]

export { snapshotsRoutes }
