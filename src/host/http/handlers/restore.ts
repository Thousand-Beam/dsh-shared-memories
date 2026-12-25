/**
 * dsh-shared-memories — 恢复链路重试（POST /restore/retry）
 */

import type { RequestContext, RouteDefinition } from '../deps.js'
import { ApiError } from '../errors.js'
import { ok, sendJson } from '../respond.js'

async function handleRestoreRetry({ res, deps }: RequestContext): Promise<void> {
  // 恢复链路失败（degraded 只读）时，前端横幅上的「重试」按钮走这里：
  // 重新拉取 → 校验 → 回放，成功后 barrier 回到 ready，写入闸门随之打开。
  const engine = deps.restore()
  if (!engine) throw new ApiError('restore-unavailable', '恢复服务尚未就绪', 503)
  const outcome = await engine.retry()
  const detail =
    outcome.error === undefined
      ? ''
      : outcome.error instanceof Error
        ? outcome.error.message
        : String(outcome.error)
  return sendJson(
    res,
    200,
    ok({ status: outcome.status, code: outcome.code ?? '', detail }),
  )
}

const restoreRoutes: RouteDefinition[] = [
  { method: 'POST', path: '/restore/retry', handle: handleRestoreRetry },
]

export { restoreRoutes }
