/**
 * dsh-shared-memories — 彻底销毁（POST /purge）
 * ---------------------------------------------------------------------------
 * HTTP 层只做请求解析、确认位校验、可写屏障与响应；id 解析与销毁编排在
 * memory/console/purge.ts。
 */

import { ConsoleError } from '../../memory/console/errors.js'
import { purgeAgent } from '../../memory/console/purge.js'
import { consoleContext } from '../console-context.js'
import type { RequestContext, RouteDefinition } from '../deps.js'
import { ok, readJson, reqStr, sendJson } from '../respond.js'

async function handlePurge({ req, res, deps }: RequestContext): Promise<void> {
  const body = await readJson(req)
  const agentId = reqStr(body, 'agentId')
  if (!deps.purge) throw new ConsoleError('purge-unavailable', '销毁服务尚未就绪', 503)
  if (body.confirm !== true) {
    throw new ConsoleError('confirm-required', '销毁不可撤销，需要 confirm=true')
  }
  deps.barrier.assertWritable('purge')
  const result = await purgeAgent(consoleContext(deps), agentId)
  return sendJson(res, 200, ok(result))
}

const purgeRoutes: RouteDefinition[] = [
  { method: 'POST', path: '/purge', handle: handlePurge },
]

export { purgeRoutes }
