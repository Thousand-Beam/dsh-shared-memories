/**
 * dsh-shared-memories — HTTP 路由表与统一分派
 * ---------------------------------------------------------------------------
 * 所有路由挂在同一个前缀 `/dsh/shared-memories` 下，由 webServer 服务分派。
 *
 * 设计取舍：**只注册一条 prefix 路由，内部按 pathname 二次分派**。
 *   - 好处：客户端 api.ts 的 19 个端点只对应一次 `webServer.register`，装配失败
 *     点只有一个；新增端点不会因为"忘了写 policy"而在装配期炸掉（mneme 的做法
 *     是逐条 exact，好处是每个端点独立声明策略，代价是 40+ 次登记）。
 *   - 代价：鉴权策略是整条前缀级的。这里选 `token-write`——读接口开放（面板要
 *     能读），写接口在配置了 apiToken 时必须带 Bearer。
 *
 * 分派结构：handler 按域拆在 ./handlers/*，各自导出 `{ method, path, handle }`
 * 路由定义；这里汇总成 ROUTE_TABLE，dispatch 先补宿主 connection 鉴权，再按
 * method + path 查表，异常统一经 statusOf/describe 映射。查表与原来的 if 链在
 * 路由行为上等价：同一 (method, path) 只注册一次，先出现者优先，未命中 404。
 *
 * 每个 handler 都只做三件事：解析参数 → 调领域对象 → 包成 `{ok,data}`。
 * 业务判断一律不进这一层，否则测试就得开 HTTP 才能覆盖规则。
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import type { MemoriesApiDeps, RequestContext, RouteDefinition, WebServerLike } from './deps.js'
import { describe, statusOf } from './errors.js'
import { sendJson } from './respond.js'
import { doctorRoutes } from './handlers/doctor.js'
import { stateRoutes } from './handlers/state.js'
import { restoreRoutes } from './handlers/restore.js'
import { memoriesRoutes } from './handlers/memories.js'
import { snapshotsRoutes } from './handlers/snapshots.js'
import { quarantineRoutes } from './handlers/quarantine.js'
import { personaRoutes } from './handlers/persona.js'
import { skillsRoutes } from './handlers/skills.js'
import { userProfileRoutes } from './handlers/user-profile.js'
import { identitiesRoutes } from './handlers/identities.js'
import { sessionRoutes } from './handlers/session.js'
import { distillRoutes } from './handlers/distill.js'
import { purgeRoutes } from './handlers/purge.js'
import { rulesRoutes } from './handlers/rules.js'
import { saveRoutes } from './handlers/save.js'
import { settingsRoutes } from './handlers/settings.js'
import { importerRoutes } from './handlers/importer.js'

export const API_PREFIX = '/dsh/shared-memories'

/** 全量路由定义（按域分组；每个 (method, path) 只注册一次）。 */
const ROUTES: readonly RouteDefinition[] = [
  ...doctorRoutes,
  ...stateRoutes,
  ...restoreRoutes,
  ...memoriesRoutes,
  ...snapshotsRoutes,
  ...quarantineRoutes,
  ...personaRoutes,
  ...skillsRoutes,
  ...userProfileRoutes,
  ...identitiesRoutes,
  ...sessionRoutes,
  ...distillRoutes,
  ...purgeRoutes,
  ...rulesRoutes,
  ...saveRoutes,
  ...settingsRoutes,
  ...importerRoutes,
]

type RouteHandler = RouteDefinition['handle']

/** method → path → handler；同一键重复定义时保留先注册的那个（与原 if 链一致）。 */
function buildRouteTable(routes: readonly RouteDefinition[]): Map<string, Map<string, RouteHandler>> {
  const table = new Map<string, Map<string, RouteHandler>>()
  for (const route of routes) {
    let byPath = table.get(route.method)
    if (!byPath) {
      byPath = new Map()
      table.set(route.method, byPath)
    }
    if (!byPath.has(route.path)) byPath.set(route.path, route.handle)
  }
  return table
}

const ROUTE_TABLE = buildRouteTable(ROUTES)

/** 统一登记入口：返回 disposer，交给 ctx.effect 管理生命周期。 */
export function registerRoutes(webServer: WebServerLike, deps: MemoriesApiDeps): () => void {
  return webServer.register({
    kind: 'prefix',
    path: API_PREFIX,
    policy: 'token-write',
    handler: (req, res) => {
      void dispatch(req, res, deps).catch((error: unknown) => {
        sendJson(res, 500, { ok: false, error: { code: 'internal-error', message: describe(error) } })
      })
    },
  })
}

async function dispatch(
  req: IncomingMessage,
  res: ServerResponse,
  deps: MemoriesApiDeps,
): Promise<void> {
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`)
  const path = url.pathname.slice(API_PREFIX.length) || '/'
  const method = (req.method ?? 'GET').toUpperCase()

  // P0（评价三）：宿主的 webServer.register 会静默忽略 route.policy（token-write 从不
  // 被检查），所以「彻底销毁」这类破坏性写操作对任何能摸到本机端口的人都是裸奔的。
  // 这里对所有请求（含读）补一道宿主 connection 鉴权（cookie / API 令牌 / Host-Origin
  // 栅栏）——读接口同样泄露全部记忆、快照清单与隔离区数据，不能只护写不护读（终审
  // D-07）。面板是同源 fetch（默认带 cookie），能正常通过；裸 curl 无 cookie 会被拒。
  // connection 拿不到时跳过（无 webServer 的 headless profile 本就没有 HTTP 面）。
  if (typeof deps.connection?.requestRejection === 'function') {
    const rejection = deps.connection.requestRejection(req)
    if (rejection !== undefined) {
      const status = rejection === 403 ? 403 : 401
      return sendJson(res, status, {
        ok: false,
        error: { code: 'unauthorized', message: '需要有效的浏览器会话或 API 令牌' },
      })
    }
  }

  try {
    const handler = ROUTE_TABLE.get(method)?.get(path)
    if (!handler) {
      return sendJson(res, 404, { ok: false, error: { code: 'not-found', message: `${method} ${path}` } })
    }
    const ctx: RequestContext = { req, res, deps, url, path, method }
    return await handler(ctx)
  } catch (error) {
    const mapped = statusOf(error)
    return sendJson(res, mapped.status, { ok: false, error: { code: mapped.code, message: describe(error) } })
  }
}

export { dispatch }
