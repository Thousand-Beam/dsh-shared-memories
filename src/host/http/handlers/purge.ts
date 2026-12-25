/**
 * dsh-shared-memories — 彻底销毁（POST /purge）
 */

import { isSafeScopeToken } from '../../../shared/scope.js'
import type { RequestContext, RouteDefinition } from '../deps.js'
import { ApiError } from '../errors.js'
import { ok, readJson, reqStr, sendJson } from '../respond.js'
import { resolvePersonaIdOf } from '../scope.js'

async function handlePurge({ req, res, deps }: RequestContext): Promise<void> {
  const body = await readJson(req)
  const agentId = reqStr(body, 'agentId')
  const purge = deps.purge
  if (!purge) throw new ApiError('purge-unavailable', '销毁服务尚未就绪', 503)
  if (body.confirm !== true) throw new ApiError('confirm-required', '销毁不可撤销，需要 confirm=true')
  deps.barrier.assertWritable('purge')
  // 会话 id / 人格 id 都会拼进 persona/<id>.json 等文件路径，先过 scope 令牌校验，
  // 拒绝 `../` 之类的路径穿越字符，不让 HTTP 参数变成删到数据目录之外的文件。
  if (!isSafeScopeToken(agentId)) {
    throw new ApiError('invalid-agent-id', '会话 id 含非法字符，拒绝执行', 400)
  }
  const personaId = resolvePersonaIdOf(deps, agentId)
  if (!isSafeScopeToken(personaId)) {
    throw new ApiError('invalid-persona-id', '人格 id 含非法字符，拒绝执行', 400)
  }
  const result = await purge({ agentId: personaId, sessionId: agentId })
  // 会话本体的清理由 purge 内部完成（dropHostSessionTraces 只删会话日志）。
  // 不在这里额外删投影缓存 / workspace.json：那两样是宿主持有状态，插件直接改磁盘
  // 会跟宿主内存态打架，正是 v0.3.4 修的「未分组 + 未命名」幽灵 bug。
  return sendJson(res, 200, ok(result))
}

const purgeRoutes: RouteDefinition[] = [
  { method: 'POST', path: '/purge', handle: handlePurge },
]

export { purgeRoutes }
