/**
 * dsh-shared-memories — 自检（GET /doctor）
 */

import type { RequestContext, RouteDefinition } from '../deps.js'
import { ApiError } from '../errors.js'
import { ok, sendJson } from '../respond.js'

async function handleDoctor({ res, deps }: RequestContext): Promise<void> {
  const doctor = deps.doctor
  if (!doctor) throw new ApiError('doctor-unavailable', '自检服务尚未就绪', 503)
  return sendJson(res, 200, ok(await doctor()))
}

const doctorRoutes: RouteDefinition[] = [
  { method: 'GET', path: '/doctor', handle: handleDoctor },
]

export { doctorRoutes }
