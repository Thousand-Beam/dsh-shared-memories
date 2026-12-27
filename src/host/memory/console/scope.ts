/**
 * dsh-shared-memories — 控制台作用域与人格解析工具
 */

import type { Scope } from '../../../shared/scope.js'
import type { SqlDriver } from '../../../shared/types.js'
import { resolvePersonaId } from '../persona-identity.js'

/** 把 persona_state.traits 列的 JSON 文本转成「有限数值」映射；坏数据一律当空。 */
export function parseTraits(raw: string): Record<string, number> {
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object') return {}
    const out: Record<string, number> = {}
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === 'number' && Number.isFinite(value)) out[key] = value
    }
    return out
  } catch {
    return {}
  }
}

/**
 * 控制台里所有写请求的作用域：workspace 恒定，agent 由调用方指定。
 *
 * 这里必须过一次 `resolvePersonaId`：界面上传下来的是**人格 id**（下拉框里那份），
 * 但历史数据也可能是某个具体会话 id。解析是幂等的——人格 id 解析回自己。
 * 少了这一步，前端换会话后传新 id，后端就查不到旧记忆（真机表现："列表 0 条"）。
 */
export function resolvePersonaIdOf(db: SqlDriver | undefined, agentId: string): string {
  const raw = agentId || 'default'
  return db ? resolvePersonaId(db, raw) : raw
}

export function scopeOf(
  db: SqlDriver | undefined,
  workspaceId: string,
  deviceId: string,
  agentId: string,
): Scope {
  const raw = agentId || 'default'
  const resolved = db ? resolvePersonaId(db, raw) : raw
  return { workspaceId, agentId: resolved, deviceId }
}
