/**
 * dsh-shared-memories — HTTP 层公共入口（薄 barrel）
 * ---------------------------------------------------------------------------
 * 外部（src/index.ts / 测试）只从这里取装配面与公共类型；实现分布在：
 *   - deps.ts      依赖契约与请求上下文类型
 *   - errors.ts    ApiError 与领域错误 → HTTP 状态码映射
 *   - respond.ts   请求体解析与响应工具
 *   - scope.ts     作用域 / 人格 id 解析
 *   - router.ts    API_PREFIX、registerRoutes、dispatch（路由表查表分派）
 *   - handlers/*   按领域拆分的 (method, path, handle) 路由与处理函数
 */

export type { WebServerLike, ConnectionLike, SettingsPayload, MemoriesApiDeps } from './deps.js'
export { API_PREFIX, registerRoutes } from './router.js'
export { listAgents } from './handlers/state.js'
