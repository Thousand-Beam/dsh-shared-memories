/**
 * dsh-shared-memories — 隔离区列表与裁决（/quarantine、/quarantine/approve、/quarantine/destroy）
 * ---------------------------------------------------------------------------
 * HTTP 层只做请求解析、可写屏障与响应；数据读取与裁决编排在 memory/console/quarantine.ts。
 */

import { listQuarantine, resolveQuarantine } from '../../memory/console/quarantine.js'
import { consoleContext } from '../console-context.js'
import type { RequestContext, RouteDefinition } from '../deps.js'
import { ok, readJson, reqStr, sendJson, str } from '../respond.js'

function handleListQuarantine({ res, deps, url }: RequestContext): void {
  const agentId = url.searchParams.get('agentId') ?? ''
  return sendJson(res, 200, ok(listQuarantine(consoleContext(deps), agentId)))
}

async function handleQuarantineVerdict({ req, res, deps, path }: RequestContext): Promise<void> {
  const body = await readJson(req)
  const quarantineId = reqStr(body, 'quarantineId')
  const by = str(body.by) ?? 'user'
  const approve = path.endsWith('/approve')
  // 隔离区的两个动作都要写库，恢复未就绪时一律拒绝（只读降级模式）。
  deps.barrier.assertWritable(approve ? 'quarantine-approve' : 'quarantine-destroy')
  await resolveQuarantine(consoleContext(deps), quarantineId, approve, by)
  return sendJson(res, 200, ok({ quarantineId }))
}

const quarantineRoutes: RouteDefinition[] = [
  { method: 'GET', path: '/quarantine', handle: handleListQuarantine },
  { method: 'POST', path: '/quarantine/approve', handle: handleQuarantineVerdict },
  { method: 'POST', path: '/quarantine/destroy', handle: handleQuarantineVerdict },
]

export { quarantineRoutes }
