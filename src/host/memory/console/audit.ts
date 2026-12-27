/**
 * dsh-shared-memories — 控制台审计主键
 */

/**
 * D-06：audit_id 主键不能只用毫秒时间戳——并发请求同毫秒会撞 PRIMARY KEY 抛异常，
 * 让读路由（GET /memories）里的审计写把整个请求打成 500。加一段随机尾缀消碰撞。
 */
export function auditId(now = Date.now()): string {
  return `aud_${now.toString(36)}_${Math.random().toString(36).slice(2, 10)}`
}
