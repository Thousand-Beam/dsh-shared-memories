/**
 * dsh-shared-memories — 控制台总览（GET /state）与人格列表
 * ---------------------------------------------------------------------------
 * HTTP 层只做请求解析、可写屏障与响应；人格列表 SQL 与总览拼装在 memory/console/state.ts。
 */

import type { AgentSummary, ConsoleBootstrap } from '../../../shared/console-api.js'
import { bootstrapState, listAgents as listAgentsDomain } from '../../memory/console/state.js'
import { consoleContext } from '../console-context.js'
import type { MemoriesApiDeps, RequestContext, RouteDefinition } from '../deps.js'
import { describeDetail, ok, sendJson } from '../respond.js'

function stateOf(deps: MemoriesApiDeps): ConsoleBootstrap {
  return bootstrapState(
    consoleContext(deps),
    deps.barrier.phase,
    describeDetail(deps.barrier.detail),
  )
}

/** 兼容导出：人格列表已迁到领域层，这里保留原签名供 routes.ts / 调用方使用。 */
function listAgents(deps: MemoriesApiDeps): AgentSummary[] {
  return listAgentsDomain(consoleContext(deps))
}

function handleState({ res, deps }: RequestContext): void {
  return sendJson(res, 200, ok(stateOf(deps)))
}

const stateRoutes: RouteDefinition[] = [
  { method: 'GET', path: '/state', handle: handleState },
]

export { listAgents, stateRoutes }
