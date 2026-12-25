/**
 * dsh-shared-memories — 记忆提炼任务（POST /distill、GET /distill/job）
 */

import { isArchiveMode } from '../../../shared/session-policy.js'
import type { RequestContext, RouteDefinition } from '../deps.js'
import { ApiError } from '../errors.js'
import { ok, readJson, reqStr, sendJson } from '../respond.js'

async function handleDistill({ req, res, deps }: RequestContext): Promise<void> {
  const body = await readJson(req)
  const sessionId = reqStr(body, 'sessionId')
  const mode = isArchiveMode(body.mode) && body.mode !== 'off' ? body.mode : 'incremental'
  const start = deps.distill
  if (!start) throw new ApiError('distill-unavailable', '提炼服务尚未就绪', 503)
  deps.barrier.assertWritable('distill')
  return sendJson(res, 200, ok(start({ sessionId, mode })))
}

function handleDistillJob({ res, deps, url }: RequestContext): void {
  const jobId = url.searchParams.get('jobId') ?? ''
  const sessionId = url.searchParams.get('sessionId') ?? ''
  if (jobId === '' && sessionId === '') throw new ApiError('missing-job', '缺少 jobId 或 sessionId')
  const job = deps.distillJob?.({ ...(jobId !== '' ? { jobId } : {}), ...(sessionId !== '' ? { sessionId } : {}) })
  return sendJson(res, 200, ok(job ?? null))
}

const distillRoutes: RouteDefinition[] = [
  { method: 'POST', path: '/distill', handle: handleDistill },
  { method: 'GET', path: '/distill/job', handle: handleDistillJob },
]

export { distillRoutes }
