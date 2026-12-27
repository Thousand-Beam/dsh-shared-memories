/**
 * dsh-shared-memories — 控制台总览与会话列表面向领域服务
 * ---------------------------------------------------------------------------
 * listAgents 的 SQL 从 HTTP handler 迁到这里；按「有名字或有记忆」过滤，排序为
 * 活跃记忆多的在前。stateOf 拼出控制台开机响应（bootstrap）。
 */

import type { AgentSummary, ConsoleBootstrap } from '../../../shared/console-api.js'
import { countSkills } from '../skill-registry.js'
import type { ConsoleContext } from './context.js'
import { parseTraits } from './scope.js'

export interface AgentRow {
  agent_id: string
  workspace_id: string
  name: string
  age: number
  traits: string
  memory_count: number
}

export function listAgents(ctx: ConsoleContext): AgentSummary[] {
  const db = ctx.db
  if (!db) return []
  try {
    const rows = db.all<AgentRow>(
      `SELECT p.agent_id, p.workspace_id, p.name, p.age, p.traits,
              (SELECT COUNT(*) FROM memory_entity e
                WHERE e.workspace_id = p.workspace_id AND e.agent_id = p.agent_id) AS memory_count
         FROM persona_state p
        WHERE p.workspace_id = ?
        ORDER BY memory_count DESC, p.agent_id`,
      [ctx.workspaceId],
    )
    const identities = ctx.identity?.()
    const personaIds = new Set((identities?.all() ?? []).map((item) => item.personaId))
    return rows
      .filter((row) => {
        const memoryCount = Number(row.memory_count ?? 0)
        const named = (row.name ?? '').trim() !== ''
        if (named || memoryCount > 0) return true
        if (personaIds.size === 0) return true
        return personaIds.has(row.agent_id)
      })
      .map((row) => ({
        agentId: row.agent_id,
        workspaceId: row.workspace_id,
        name: row.name || '',
        age: row.age,
        traits: parseTraits(row.traits),
        skillCount: countSkills(db, { workspaceId: row.workspace_id, agentId: row.agent_id }),
        memoryCount: Number(row.memory_count ?? 0),
        sessionCount: identities ? Math.max(1, identities.sessionsOf(row.agent_id).length) : 1,
      }))
  } catch {
    return []
  }
}

export function bootstrapState(
  ctx: ConsoleContext,
  phase: ConsoleBootstrap['phase'],
  phaseDetail: string,
): ConsoleBootstrap {
  const agents = listAgents(ctx)
  return {
    phase,
    phaseDetail,
    agents,
    activeAgentId: agents[0]?.agentId ?? '',
    snapshotKeep: ctx.snapshotKeep,
    allowGlobalSearch: ctx.allowGlobalSearch,
    workspaceId: ctx.workspaceId,
    deviceId: ctx.deviceId,
  }
}
