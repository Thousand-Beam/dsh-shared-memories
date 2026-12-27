/**
 * dsh-shared-memories — 兼容出口：作用域与人格解析工具已下沉到领域层
 * ---------------------------------------------------------------------------
 * HTTP handler 不再在这里拼作用域，也不再直接读数据库；
 * 真实实现见 host/memory/console/scope.ts。
 */

export { parseTraits, resolvePersonaIdOf, scopeOf } from '../memory/console/scope.js'
