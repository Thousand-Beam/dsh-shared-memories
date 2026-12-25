/**
 * dsh-shared-memories — 手动保存快照（POST /save）
 */

import type { RequestContext, RouteDefinition } from '../deps.js'
import { ok, sendJson } from '../respond.js'

async function handleSave({ res, deps }: RequestContext): Promise<void> {
  // 恢复没 ready 时不许写：否则快照会把"半恢复"的库当成真身提交上去。
  deps.barrier.assertWritable('manual-snapshot')
  const result = await deps.saveNow()
  return sendJson(res, 200, ok(result))
}

const saveRoutes: RouteDefinition[] = [
  { method: 'POST', path: '/save', handle: handleSave },
]

export { saveRoutes }
