/**
 * dsh-shared-memories — 会话→人格绑定总览与改绑（GET/POST /identity）
 */

import { isSafeScopeToken } from '../../../shared/scope.js'
import { PersonaIdentityStore } from '../../memory/persona-identity.js'
import type { IdentityBundle } from '../../../shared/console-api.js'
import type { MemoriesApiDeps, RequestContext, RouteDefinition } from '../deps.js'
import { ApiError } from '../errors.js'
import { ok, readJson, reqStr, sendJson, str } from '../respond.js'

/**
 * 身份绑定总览：哪个人格下面挂了哪些会话。
 *
 * 这是"换会话会不会继承"唯一能被看见的证据——界面不做这层展示，
 * 用户就只能靠"它还记得我吗"这种体感去猜。
 */
function readIdentities(deps: MemoriesApiDeps): IdentityBundle {
  const db = deps.db()
  const empty: IdentityBundle = { workspaceId: deps.workspaceId, personas: [], sessions: [] }
  if (!db) return empty
  const store = deps.identity?.() ?? new PersonaIdentityStore({ db })
  try {
    return {
      workspaceId: deps.workspaceId,
      personas: store.personas(deps.workspaceId).map((persona) => ({
        personaId: persona.personaId,
        sessionCount: persona.sessionCount,
        lastSeenAt: persona.lastSeenAt,
      })),
      sessions: store
        .all()
        .filter((identity) => identity.workspaceId === deps.workspaceId)
        .map((identity) => ({
          agentId: identity.agentId,
          personaId: identity.personaId,
          boundAt: identity.boundAt,
          lastSeenAt: identity.lastSeenAt,
        })),
    }
  } catch {
    return empty
  }
}

/**
 * 改绑一个会话。
 *
 * - `bind`：把这个会话挂到指定人格下（"它不是新人，接着上一个人格继续"）；
 * - `split`：反过来，让它成为独立人格（用户明确想并行两个不同人设时用）。
 *
 * 两个动作都写 journal：绑定关系本身也是一种需要漫游的状态。
 */
async function writeIdentity(deps: MemoriesApiDeps, body: Record<string, unknown>): Promise<IdentityBundle> {
  const db = deps.db()
  if (!db) throw new ApiError('db-unavailable', '记忆库尚未就绪', 503)
  const store = deps.identity?.() ?? new PersonaIdentityStore({ db })
  const agentId = reqStr(body, 'agentId')
  // V62-21：脏 agentId（路径穿越）入库后重启时炸宿主，与 /persona /skills 同规则。
  if (!isSafeScopeToken(agentId)) {
    throw new ApiError('invalid-agent-id', 'agentId 含非法字符，拒绝写入', 400)
  }
  const action = str(body.action) ?? 'bind'
  if (action === 'split') {
    await store.bindTo(agentId, deps.workspaceId, agentId, 'user')
  } else {
    const personaId = str(body.personaId) || store.resolve(agentId)
    // T7-1：personaId 会拼进 persona/<id>.json 文件路径，脏值（路径穿越）落库后
    // 重启时炸宿主。与 agentId 同规则，先过 scope 令牌校验再写。
    if (!isSafeScopeToken(personaId)) {
      throw new ApiError('invalid-persona-id', 'personaId 含非法字符，拒绝写入', 400)
    }
    await store.bindTo(agentId, deps.workspaceId, personaId, 'user')
  }
  return readIdentities(deps)
}

function handleReadIdentities({ res, deps }: RequestContext): void {
  return sendJson(res, 200, ok(readIdentities(deps)))
}

async function handleWriteIdentity({ req, res, deps }: RequestContext): Promise<void> {
  const body = await readJson(req)
  deps.barrier.assertWritable('identity-edit')
  return sendJson(res, 200, ok(await writeIdentity(deps, body)))
}

const identitiesRoutes: RouteDefinition[] = [
  { method: 'GET', path: '/identity', handle: handleReadIdentities },
  { method: 'POST', path: '/identity', handle: handleWriteIdentity },
]

export { identitiesRoutes }
