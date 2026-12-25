/**
 * 提示词构建与逐轮召回：人格摘要 + 已确认规则 + 技能段 + 按当前这句召回。
 * ---------------------------------------------------------------------------
 * buildPrompt 是同步纯读；recallSection 跑在每个请求的组装路径上，绝不抛错。
 */

import type { Config as SharedConfig } from '../../config.js'
import type { PersonaIdentity } from '../../shared/persona-identity.js'
import { normalizeRuleCards } from '../../shared/persona-tone.js'
import { isSafeScopeToken, type Scope } from '../../shared/scope.js'
import type { SkillBinding } from '../../shared/skills.js'
import { normalizeBindings } from '../../shared/skills.js'
import { profileAddress, type UserProfile } from '../../shared/user-profile.js'
import { readSkillBindings } from '../memory/skill-registry.js'
import { PersonaIdentityStore } from '../memory/persona-identity.js'
import { markRecalled, recallMemories, renderRecallBlock } from '../memory/recall.js'
import { ScopedQuery, type MemoryHit } from '../memory/scoped-query.js'
import { UserProfileStore } from '../memory/user-profile.js'
import { renderPersona, type PersonaSnapshot } from '../prompt/sections.js'
import type { SnapshotAgentState } from '../snapshot/engine.js'
import type { SharedHost } from './host-bridge.js'
import type { Runtime } from './runtime.js'

/** 从各种事件负载里挖 agent id（`agent/created` 是 `{agent:{id}}`，Prompt 上下文也是）。 */
export function readAgentId(payload: unknown): string {
  if (!payload || typeof payload !== 'object') return ''
  const record = payload as { agent?: { id?: unknown }; agentId?: unknown; id?: unknown }
  const candidate = record.agent?.id ?? record.agentId ?? record.id
  return typeof candidate === 'string' ? candidate : ''
}

/** 会话 id 可能挂在 payload.session / payload.agent.session / payload.sessionId 上。 */
export function readSessionId(payload: unknown): string {
  if (!payload || typeof payload !== 'object') return ''
  const record = payload as {
    session?: { id?: unknown }
    sessionId?: unknown
    agent?: { session?: { id?: unknown }; sessionId?: unknown }
  }
  const candidate =
    record.session?.id ?? record.sessionId ?? record.agent?.session?.id ?? record.agent?.sessionId
  return typeof candidate === 'string' ? candidate : ''
}

/** 逐轮召回段的 order：排在团队身份（125）之后、harness 说明（200）之前。 */
export function recallOrderOf(host: SharedHost): number {
  try {
    const teamOrder = host.systemPrompt.getSectionOrder?.('TEAM_IDENTITY')
    if (typeof teamOrder === 'number' && Number.isFinite(teamOrder)) return teamOrder + 5
  } catch {
    /* 老宿主没有这个 order 名字：用默认值 */
  }
  return 150
}

/**
 * 从提示词上下文里读"用户刚说的那句话"。
 *
 * `context.text(ctx)` 拿到的是 `{ agent, scope, signal }`，`agent.session` 上有
 * `surface.nodes`（按 seq 排的事件列表）与 `eventAt(seq)`。这里只往前翻 20 条，
 * 找到最近一条 `user/message` 就停 —— 再往前翻是历史，不是"当前这句话"。
 */
function readRecentUserText(payload: unknown): string {
  const session = (payload as { agent?: { session?: unknown } } | undefined)?.agent?.session
  if (!session || typeof session !== 'object') return ''
  const surface = session as {
    surface?: { nodes?: Iterable<unknown> }
    eventAt?: (seq: number) => unknown
  }
  const nodes = surface.surface?.nodes
  if (nodes === undefined || typeof surface.eventAt !== 'function') return ''
  // `surface.nodes` 在宿主里是可迭代的 seq 集合（不保证是数组），统一摊平。
  const list = Array.isArray(nodes) ? nodes : Array.from(nodes)
  // 只回翻最近 20 条：已知取舍。工具密集的轮次可能漏掉更早的当前消息，
  // 但回翻太多会把无关历史误当"用户刚说的话"。
  for (let index = list.length - 1; index >= 0 && index >= list.length - 20; index -= 1) {
    const node = list[index] as { seq?: unknown } | number
    const seq = typeof node === 'number' ? node : typeof node?.seq === 'number' ? node.seq : undefined
    if (seq === undefined) continue
    let event: unknown
    try {
      event = surface.eventAt(seq)
    } catch {
      continue
    }
    const record = event as { type?: unknown; data?: { content?: unknown } } | undefined
    if (record?.type !== 'user/message') continue
    const text = textOfContent(record.data?.content)
    if (text !== '') return text
  }
  return ''
}

/** 把消息内容块压成纯文本（只取 text 块，工具结果与推理块一律不要）。 */
function textOfContent(content: unknown): string {
  if (typeof content === 'string') return content.trim()
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const block of content) {
    if (typeof block === 'string') {
      parts.push(block)
      continue
    }
    const record = block as { type?: unknown; text?: unknown } | undefined
    if (record?.type === 'text' && typeof record.text === 'string') parts.push(record.text)
  }
  return parts.join('\n').trim()
}

/**
 * 逐轮召回段。
 *
 * 组装期**绝不能抛错**：这个函数跑在每个请求的提示词组装路径上，抛一次就是
 * 整轮对话失败。所以整个函数体是 try/catch，任何异常都退化成空串（= 这轮没有
 * 记忆注入，但对话照常）。
 */
export function recallSection(runtime: Runtime, config: SharedConfig, context: unknown, onWarn: (message: string) => void): string {
  try {
    const db = runtime.db
    if (db === undefined) return ''
    const retrieval = config.memory.retrieval
    const topK = Math.trunc(retrieval.injectTopK)
    if (!Number.isFinite(topK) || topK <= 0) return ''

    const sessionId = readSessionId(context) || readAgentId(context) || 'default'
    const ephemeral = runtime.policies?.isEphemeral(sessionId) === true
    // 无痕会话"可读不写"：preview 不落 persona_identity，也能读到继承来的锚点人格。
    const personaId = ephemeral
      ? (runtime.identity?.preview(sessionId, runtime.workspaceId) ?? sessionId)
      : (runtime.identity?.resolve(sessionId) ?? sessionId)

    const query = readRecentUserText(context)
    // 读不到"当前这句"时只带 3 条热记忆，不把六条无关条目塞进每一轮。
    const limit = query === '' ? Math.min(3, topK) : topK
    const hits = recallMemories(
      db,
      { workspaceId: runtime.workspaceId, agentId: personaId, deviceId: runtime.deviceId },
      query,
      {
        limit,
        budgetChars: retrieval.injectChars,
        kinds: ['fact', 'preference', 'decision', 'pitfall', 'persona'],
      },
    )
    if (hits.length === 0) return ''
    // 无痕会话连"被召回时间"都不写：不留痕包括统计痕迹。
    if (!ephemeral) markRecalled(db, hits.map((hit) => hit.entityId))
    return renderRecallBlock(hits)
  } catch (error) {
    onWarn(`逐轮召回失败（已跳过本轮注入）：${error instanceof Error ? error.message : String(error)}`)
    return ''
  }
}

/** 内存登记：agent → 它开过的会话集合。 */
export function trackPresence(runtime: Runtime, agentId: string, sessionId: string): void {
  if (!agentId) return
  const entry = runtime.liveAgents.get(agentId) ?? { sessions: new Set<string>(), lastSeenAt: 0 }
  if (sessionId) entry.sessions.add(sessionId)
  entry.lastSeenAt = Date.now()
  runtime.liveAgents.set(agentId, entry)
}

/**
 * 把会话 id 解析成稳定人格 id，并在首次见到这个会话时建绑定。
 *
 * 失败时退回会话 id 本身：绑定是"增强"，不是"前置条件"——数据库半迁移、
 * 表还没建好时，也必须让对话照常进行，只是这一轮不继承。
 */
export async function resolveIdentity(runtime: Runtime, agentId: string, workspaceId: string): Promise<string> {
  if (!agentId) return agentId
  try {
    if (!runtime.identity) return agentId
    return await runtime.identity.touch(agentId, workspaceId)
  } catch {
    return agentId
  }
}

/**
 * 让 `agent/created` 的 Agent 立刻出现在 persona_state 里。
 *
 * 只插不改：`ON CONFLICT DO NOTHING`——已有的人格（用户改过的名字/年龄/特质）
 * 绝不能被"开机事件"覆盖掉，这是真实数据与"存在性登记"的边界。
 */
export function ensureAgentRow(runtime: Runtime, agentId: string, workspaceId: string): void {
  if (!runtime.db) return
  try {
    runtime.db.run(
      `INSERT INTO persona_state (agent_id, workspace_id, name, age, traits, baseline_hash, updated_at)
       VALUES (?,?,?,?,?,?,?)
       ON CONFLICT(agent_id, workspace_id) DO NOTHING`,
      [agentId, workspaceId, '', 10, '{}', '', Date.now()],
    )
  } catch {
    /* 人格表还没迁移完：下一轮 agent/created 再补，不阻塞启动 */
  }
}

/**
 * 采集所有已注册 agent 的状态用于快照。
 *
 * 读的是 `persona_state`（人格真相由 journal 回放得来，这里只是物化视图）：
 * 快照必须覆盖**所有** agent，否则"多智能体"就会退化成"只漫游了一个人"。
 */
export function collectAgents(runtime: Runtime): SnapshotAgentState[] {
  if (!runtime.db) return []
  try {
    const rows = runtime.db.all<{
      agent_id: string
      workspace_id: string
      name: string
      age: number
      traits: string
      baseline_hash: string
      rule_cards?: string
    }>(`SELECT agent_id, workspace_id, name, age, traits, baseline_hash, rule_cards FROM persona_state`)
    const byAgent = new Map<string, { agentId: string; workspaceIds: string[]; persona: Record<string, unknown>; sessions: string[]; skills: SkillBinding[] }>()
    for (const row of rows) {
      const current =
        byAgent.get(row.agent_id) ??
        { agentId: row.agent_id, workspaceIds: [], persona: {}, sessions: [] as string[], skills: [] }
      current.workspaceIds.push(row.workspace_id)
      current.persona = {
        name: row.name,
        age: row.age,
        traits: safeJson(row.traits),
        baselineHash: row.baseline_hash,
        workspaceId: row.workspace_id,
        ruleCards: normalizeRuleCards(row.rule_cards ?? '[]'),
      }
      byAgent.set(row.agent_id, current)
    }
    // 再并上"刚创建、还没写过记忆"的 Agent（内存登记），否则它们不会进快照。
    for (const [agentId, entry] of runtime.liveAgents) {
      const current =
        byAgent.get(agentId) ??
        { agentId, workspaceIds: [], persona: {}, sessions: [] as string[], skills: [] }
      if (!current.workspaceIds.includes(runtime.workspaceId)) {
        current.workspaceIds.push(runtime.workspaceId)
      }
      // 会话指针并集：人格表里存不下"这台机器上开过哪些会话"，只能靠内存登记。
      current.sessions = [...new Set([...current.sessions, ...entry.sessions])]
      byAgent.set(agentId, current)
    }
    // 技能绑定：按 (workspace, agent) 逐个取，绝不跨 Agent 合并。
    // 一个 Agent 可能横跨多个工作区且各挂不同技能，所以是"每个工作区各取一份再并集"。
    for (const current of byAgent.values()) {
      const merged: SkillBinding[] = []
      for (const workspaceId of current.workspaceIds) {
        merged.push(...readSkillBindings(runtime.db, { workspaceId, agentId: current.agentId }))
      }
      current.skills = normalizeBindings(merged)
    }
    return [...byAgent.values()]
  } catch {
    return []
  }
}

/**
 * 用户画像快照采集：整表上行。
 *
 * 画像只有 workspace 维度、体积极小（一个工作区一行），所以不做筛选——
 * 少带一个工作区，就等于那台机器恢复后忘掉一个项目里的称呼。
 */
export function collectProfiles(runtime: Runtime): UserProfile[] {
  if (!runtime.db) return []
  try {
    return new UserProfileStore({ db: runtime.db }).all()
  } catch {
    return []
  }
}

/**
 * 重建提示词缓存。
 *
 * 只放"每次对话都值得花钱的"内容：人格摘要 + 已确认规则 + 少量高重要度记忆。
 * 全量记忆绝不进 System Prompt——那是检索引擎的活，塞进提示词只会烧 token。
 */
export async function refreshPrompt(runtime: Runtime, config: SharedConfig): Promise<void> {
  if (!runtime.db) return
  let agents: string[] = []
  try {
    agents = runtime.db
      .all<{ agent_id: string }>(`SELECT DISTINCT agent_id FROM persona_state`)
      .map((row) => row.agent_id)
  } catch {
    agents = []
  }
  if (agents.length === 0) agents = ['default']

  for (const agentId of agents) {
    runtime.promptCache.set(agentId, buildPrompt(runtime, config, agentId))
  }
}

/**
 * 组装某个人格的系统提示片段。**同步 + 纯读**：渲染期现算也不会写库，
 * 所以无痕会话可以临时借锚点人格的提示，而不留下一行登记。
 */
export function buildPrompt(runtime: Runtime, config: SharedConfig, agentId: string): string {
  const db = runtime.db
  // refreshPrompt 里已经挡过一次，但渲染期现算的入口也要自己挡：没库就当没有记忆。
  if (db === undefined) return ''
  // D-09 防御纵深：脏 agentId（如历史遗留的 ../../etc）不该在渲染期让 ScopedQuery
  // 的 assertScope 抛 ScopeViolation 把整个宿主炸到起不来。写入侧已拦截，这里容错跳过。
  if (!isSafeScopeToken(agentId)) return ''
  const scope: Scope = {
    workspaceId: runtime.workspaceId,
    agentId,
    deviceId: runtime.deviceId,
  }
  const query = new ScopedQuery(db, scope, {
    allowGlobalSearch: config.isolation.allowGlobalSearch,
  })

  const personaRow = db.one<{ name: string; age: number; traits: string; baseline_hash: string; rule_cards?: string }>(
    `SELECT name, age, traits, baseline_hash, rule_cards FROM persona_state
      WHERE agent_id = ? AND workspace_id = ?`,
    [agentId, runtime.workspaceId],
  )
  const persona: PersonaSnapshot | undefined = personaRow
    ? {
        agentId,
        workspaceId: runtime.workspaceId,
        name: personaRow.name,
        age: personaRow.age,
        traits: safeJson(personaRow.traits) as Readonly<Record<string, number>>,
        ruleCards: normalizeRuleCards(personaRow.rule_cards ?? '[]'),
      }
    : undefined

  const rules = safeHits(query, { kinds: ['pitfall', 'preference', 'persona'], limit: 6 })
  const lines: string[] = []
  lines.push('## 你的记忆与人格（dsh-shared-memories）')
  // 用户画像：**按 workspace 取，与 agent 无关**——换会话、换 Agent 都还是同一个人。
  // 没有画像时不写"用户是 X"，而是写清"不知道，别猜"：留空等于把猜的权力交还模型。
  const profile = safeProfile(runtime, runtime.workspaceId)
  const address = profileAddress(profile)
  if (address !== '') {
    lines.push(`- 你的用户：${address}（称呼就用这个，不要改写成别的人名）`)
  } else {
    lines.push(
      '- 你的用户：名字尚未记录。不要从仓库署名、提交记录、设备名、工作区路径或别处出现过的名字里猜，需要时直接问。',
    )
  }
  // 人格段：renderPersona 是单一来源（含出厂性格、成长观、守候、行为基调），
  // 这里去掉它自带的「## 当前人格」二级标题，直接并入外层大标题下，避免双标题。
  lines.push(...renderPersona(persona, scope).split('\n').slice(1))
  lines.push(`- 工作区：${runtime.workspaceId}`)
  lines.push(`- 底线：${config.persona.baselineNotice}`)
  // 技能段：按 (workspaceId, agentId) 精确取，缺一个条件就会串台。
  const skills = readSkillBindings(db, scope)
  if (skills.length > 0) {
    lines.push('')
    lines.push('### 这个 Agent 当前挂载的技能')
    for (const skill of skills) {
      const version = skill.version ? ` ${skill.version}` : ''
      lines.push(`- \`${skill.skillId}\`${version}${skill.enabled ? '' : ' · 已停用'}`)
    }
  }
  if (rules.length > 0) {
    lines.push('')
    lines.push('### 已确认的规则与偏好（优先级高于一般记忆）')
    for (const hit of rules) lines.push(`- [${hit.kind}] ${compact(hit.text, 180)}`)
  }
  return `${lines.join('\n')}\n`
}

/** 检索失败不该拖垮对话：拿不到记忆就当没有。 */
function safeProfile(runtime: Runtime, workspaceId: string): UserProfile | undefined {
  if (!runtime.db) return undefined
  try {
    return new UserProfileStore({ db: runtime.db }).get(workspaceId)
  } catch {
    return undefined
  }
}

/**
 * 会话 → 人格 绑定关系快照采集。
 *
 * 不带上它，"人格漫游"只成功一半：设备 B 恢复出了人格数据，但新会话 id 在
 * B 上没有任何绑定记录，于是又变成"新会话 = 新人格 = 空记忆"。绑定必须一起走。
 */
export function collectIdentities(runtime: Runtime): PersonaIdentity[] {
  if (!runtime.db) return []
  try {
    return new PersonaIdentityStore({ db: runtime.db }).all()
  } catch {
    return []
  }
}

function safeHits(query: ScopedQuery, options: Parameters<ScopedQuery['search']>[0]): MemoryHit[] {
  try {
    return query.search(options)
  } catch {
    return []
  }
}

/**
 * 洗人格名字。
 *
 * `agent/created` 会自动登记一行人格，那时名字只能填 agent id（= 会话 uuid）。
 * 把 uuid 原样写进提示，"当前智能体"就会变成一串 session id，模型还可能把它当名字念。
 * 所以这里统一把"看起来像会话 id"的名字视为未起名。
 */
function compact(text: string, limit: number): string {
  const oneLine = text.replace(/\s+/g, ' ').trim()
  return oneLine.length <= limit ? oneLine : `${oneLine.slice(0, limit - 1)}…`
}

function safeJson(value: string): unknown {
  try {
    return JSON.parse(value) as unknown
  } catch {
    return {}
  }
}
