/**
 * dsh-shared-memories — HTTP handler 共用的作用域与人格解析工具
 */

import type { Scope } from '../../shared/scope.js'
import { resolvePersonaId } from '../memory/persona-identity.js'
import type { MemoriesApiDeps } from './deps.js'

function parseTraits(raw: string): Record<string, number> {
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
function resolvePersonaIdOf(deps: MemoriesApiDeps, agentId: string): string {
  const raw = agentId || 'default'
  const db = deps.db()
  return db ? resolvePersonaId(db, raw) : raw
}

function scopeOf(deps: MemoriesApiDeps, agentId: string): Scope {
  const raw = agentId || 'default'
  const db = deps.db()
  const resolved = db ? resolvePersonaId(db, raw) : raw
  return { workspaceId: deps.workspaceId, agentId: resolved, deviceId: deps.deviceId }
}

export { parseTraits, resolvePersonaIdOf, scopeOf }
