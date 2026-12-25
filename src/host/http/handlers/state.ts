/**
 * dsh-shared-memories — 控制台总览（GET /state）与人格列表
 */

import type { AgentSummary, ConsoleBootstrap } from '../../../shared/console-api.js'
import { countSkills } from '../../memory/skill-registry.js'
import type { MemoriesApiDeps, RequestContext, RouteDefinition } from '../deps.js'
import { describeDetail, ok, sendJson } from '../respond.js'
import { parseTraits } from '../scope.js'

function stateOf(deps: MemoriesApiDeps): ConsoleBootstrap {
  return {
    phase: deps.barrier.phase,
    phaseDetail: describeDetail(deps.barrier.detail),
    agents: listAgents(deps),
    activeAgentId: listAgents(deps)[0]?.agentId ?? '',
    snapshotKeep: deps.config.snapshot.keep,
    allowGlobalSearch: deps.config.isolation.allowGlobalSearch,
    workspaceId: deps.workspaceId,
    deviceId: deps.deviceId,
  }
}

/** 下单时"所有 Agent"从 persona_state 出——这样刚注册、还没写过记忆的 Agent 也在。 */
function listAgents(deps: MemoriesApiDeps): AgentSummary[] {
  const db = deps.db()
  if (!db) return []
  try {
    const rows = db.all<{
      agent_id: string
      workspace_id: string
      name: string
      age: number
      traits: string
      memory_count: number
    }>(
      // 排序：记忆多的排前面。控制台默认选第一个，所以要选"真的在用的那个人格"，
      // 而不是按 id 字典序第一个（旧实现会让某个空壳会话抢走默认选中）。
      `SELECT p.agent_id, p.workspace_id, p.name, p.age, p.traits,
              (SELECT COUNT(*) FROM memory_entity e
                WHERE e.workspace_id = p.workspace_id AND e.agent_id = p.agent_id) AS memory_count
         FROM persona_state p
        WHERE p.workspace_id = ?
        ORDER BY memory_count DESC, p.agent_id`,
      [deps.workspaceId],
    )
    const identities = deps.identity?.()
    // 过滤掉"历史遗留的空壳会话行"：既没名字、又没记忆、也不是任何绑定的人格。
    // 不过滤的话，下拉框里会一直挂着一串 uuid（真机反馈的原话是"满屏幕的代号"）。
    const personaIds = new Set((identities?.all() ?? []).map((identity) => identity.personaId))
    return rows
      .filter((row) => {
        const memoryCount = Number(row.memory_count ?? 0)
        const named = row.name.trim() !== ''
        if (named || memoryCount > 0) return true
        return personaIds.size === 0 ? true : personaIds.has(row.agent_id)
      })
      .map((row) => ({
        agentId: row.agent_id,
        workspaceId: row.workspace_id,
        // 名字缺省时不要回退成 agent_id：那是一串 session uuid，用户看不懂。
        name: row.name || '',
        age: row.age,
        traits: parseTraits(row.traits),
        // 只要数量，不要清单：总览页要显示"挂了几个技能"，但跨 Agent 的清单本身
        // 就是信息泄漏（能看到别人装了什么），所以这里不给。
        skillCount: countSkills(db, { workspaceId: row.workspace_id, agentId: row.agent_id }),
        memoryCount: Number(row.memory_count ?? 0),
        // 这个人格底下挂了几个会话（≥2 说明"换会话会继承"正在工作）。
        sessionCount: identities ? Math.max(1, identities.sessionsOf(row.agent_id).length) : 1,
      }))
  } catch {
    return []
  }
}

function handleState({ res, deps }: RequestContext): void {
  return sendJson(res, 200, ok(stateOf(deps)))
}

const stateRoutes: RouteDefinition[] = [
  { method: 'GET', path: '/state', handle: handleState },
]

export { listAgents, stateRoutes }
