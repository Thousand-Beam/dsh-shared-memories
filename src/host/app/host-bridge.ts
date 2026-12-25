/**
 * 宿主桥：把宿主服务收窄成插件内部使用的最小接口。
 * ---------------------------------------------------------------------------
 * 类型说明：DSH 的事件表是**按安装版本声明合并**进来的，直接 `ctx.on('x')` 会在
 * 宿主小版本变动时编译失败。这里把宿主收敛成本文件的 `SharedHost` 最小接口：
 * 保留编译期检查，又不被宿主内部事件表绑架。
 *
 * 全部走 lookupService + try/catch：这些服务在别的小版本里可能不存在，
 * 缺了就把提炼降级成规则抽取，不能因此让插件装不上（见 index.ts 文件头的装配原则）。
 */

import type { ChatTurn } from '../distill/chunker.js'
import { eventsToTurns, messagesToTurns } from '../distill/messages.js'
import type { Complete } from '../distill/service.js'
import type { ToolRegistryLike } from '../memory/memory-tools.js'
// 注入消息的来源声明只认这一处：插件名、`plugin:<插件名>`、断言全在 shared 里。
// 不允许再手写 `source: { kind: 'plugin' }`——那会在宿主格式化阶段把整个会话搞崩。
import { producerMessages } from '../../shared/message-source.js'

/** PromptSection 的最小形状（宿主真正的类型在 dsh-system-prompt 里，不在这份源码里）。 */
export interface PromptSectionLike {
  readonly name: string
  readonly order: number
  readonly text: string | ((context: unknown) => string)
  /** 关闭宿主的 `{{var}}` 插值（宿主只注册 provider/model 两个变量，正文含 `{{` 会抛错）。 */
  readonly interpolate?: boolean
}

/** 宿主里我们真正用到的最小面（见文件头注释）。 */
export interface SharedHost {
  effect(callback: () => void | (() => void)): () => void
  on(event: string, listener: (...args: unknown[]) => unknown): () => void
  /** 服务解析：cordis 4 的正规入口是 `ctx.reflect.get(name)`；老宿主上可能只有 `ctx.get`。 */
  reflect?: { get(name: string): unknown }
  get?(service: string): unknown
  /**
   * 局部注入（cordis 的 `ctx.inject`）：等依赖服务就绪后再调 callback，
   * 不因缺服务拖垮整个插件加载。老宿主可能没有此方法（退回 lookupService 同步取）。
   */
  inject?(inject: string[], callback: (ctx: unknown) => void): unknown
  logger?: {
    info?: (message: string) => void
    warn?: (message: string) => void
    error?: (message: string) => void
  }
  systemPrompt: {
    section(section: PromptSectionLike): () => void
    /**
     * 函数式上下文段：**每个请求都会重新求值**（`resolveContext`），
     * 与 `section` 的"组装期算一次"不同。逐轮召回必须用它 ——
     * 用 section 会让整场对话看到同一批记忆。
     */
    context?(section: PromptSectionLike): () => void
    /** 宿主给的推荐 order（老宿主可能没有）。 */
    getSectionOrder?(name: string): number
  }
  /** 模型工具注册面（`dsh-tools` 的 `ctx.tools`）。 */
  tools?: ToolRegistryLike
}

/**
 * 取一个可选服务。两种宿主形态都试：`reflect.get`（cordis 4 反射层）与旧式 `get`。
 * 注意：这里只能取**已经注入**的服务——插件级 inject 声明过的，或局部 inject 的
 * callback ctx 里注入过的。未注入的属性在 cordis 的 Proxy 上直接读会抛错。
 */
export function lookupService(host: SharedHost, name: string): unknown {
  if (typeof host.reflect?.get === 'function') {
    try {
      return host.reflect.get(name)
    } catch {
      /* 反射层不可用时退回 get() */
    }
  }
  if (typeof host.get === 'function') return host.get(name)
  return undefined
}

/** 宿主 workspaceRegistry（dsh-workspace）的最小投影：只取 list / unarchive / detach。 */
export interface WorkspaceRegistryLike {
  list?(): readonly {
    unarchiveSession?(sessionId: string): void | Promise<void>
    detachSession?(sessionId: string): Promise<void>
  }[]
}

/**
 * 从宿主工作区记账里摘除会话 id（幂等）。
 *
 * 为什么销毁必须走这一步：`archiveSession` 只把会话藏进归档组，**保留 sessionIds
 * 槽位**（dsh-workspace 注释：archived session keeps its sessionIds slot，unarchive
 * 要恢复原位）——所以「销毁 → 归档」之后，宿主重启重扫时这一行还会出现在侧栏，
 * 就是「删不掉的 bug」。`detachSession` 走宿主自己的 table.update 写路径，把 id
 * 从 sessionIds 数组里摘掉，且不直接改磁盘（v0.3.4「未分组幽灵」的教训）。
 *
 * @returns 调用过 detachSession 的工作区数量（0 = 服务缺失，属正常情况）。
 */
export async function detachSessionFromWorkspaces(
  registry: WorkspaceRegistryLike | undefined,
  sessionId: string,
  warn: (message: string) => void,
): Promise<number> {
  if (registry === undefined || typeof registry.list !== 'function') return 0
  if (sessionId === '') return 0
  let detached = 0
  for (const ws of registry.list() ?? []) {
    if (ws === null || typeof ws !== 'object') continue
    // 先摘归档标记：只 detach 不 unarchive 的话，id 从 workspace.sessionIds 里没了、
    // 却还躺在 archivedSessionIds 里，宿主 UI 对「已归档但没有归属」的会话会兜底渲染成
    // 「未分组」组的一行——比原来的「重启复活」更难看。unarchiveSession 只做列表过滤，
    // 不会把 id 塞回 sessionIds（dsh-workspace 的 archived 槽位与 sessionIds 是两张表）。
    if (typeof ws.unarchiveSession === 'function') {
      try {
        await ws.unarchiveSession(sessionId)
      } catch (cause) {
        warn(
          `取消会话 ${sessionId} 的归档标记失败：${cause instanceof Error ? cause.message : String(cause)}`,
        )
      }
    }
    if (typeof ws.detachSession !== 'function') continue
    try {
      await ws.detachSession(sessionId)
      detached += 1
    } catch (cause) {
      warn(
        `从工作区记账摘除会话 ${sessionId} 失败：${cause instanceof Error ? cause.message : String(cause)}`,
      )
    }
  }
  return detached
}

export interface LlmLike {
  stream?: (request: unknown) => AsyncIterable<unknown>
  prepareCall?: (config: unknown, signal?: AbortSignal) => Promise<{ stream?: (request: unknown) => AsyncIterable<unknown> }>
  resolveModel?: (provider: string, model: string, signal?: AbortSignal) => Promise<unknown>
}

export interface SessionLike {
  deriveMessages?: () => readonly unknown[]
  snapshotEvents?: () => readonly unknown[]
}

export interface SessionQueryLike {
  readSession?: (sessionId: string) => Promise<{ events?: readonly unknown[] }>
  listSessions?: () => Promise<readonly unknown[]>
}

/** 从流式 chunk 里抠文本：宿主各适配器字段不完全一致，能抠到就用。 */
export function chunkText(chunk: unknown): string {
  if (typeof chunk === 'string') return chunk
  if (chunk === null || typeof chunk !== 'object') return ''
  const record = chunk as Record<string, unknown>
  for (const key of ['text', 'delta', 'content']) {
    const value = record[key]
    if (typeof value === 'string') return value
    if (value !== null && typeof value === 'object') {
      const nested = value as Record<string, unknown>
      if (typeof nested.text === 'string') return nested.text
      if (typeof nested.content === 'string') return nested.content
      if (Array.isArray(nested.content)) {
        const parts = nested.content
          .map((block) => (block !== null && typeof block === 'object' ? (block as Record<string, unknown>).text : undefined))
          .filter((text): text is string => typeof text === 'string')
        if (parts.length > 0) return parts.join('')
      }
    }
  }
  if (Array.isArray(record.choices)) {
    const first = record.choices[0]
    if (first !== null && typeof first === 'object') {
      const delta = (first as Record<string, unknown>).delta
      if (delta !== null && typeof delta === 'object') {
        const content = (delta as Record<string, unknown>).content
        if (typeof content === 'string') return content
      }
    }
  }
  return ''
}

/**
 * 造一个 `Complete`：用宿主当前选中的模型做一次性补全。
 *
 * 注意它**不抛给上层**是错的——服务靠"抛了就走规则兜底"来判断 LLM 不可用，
 * 所以这里的每一次失败都必须原样抛出去。
 */
export function makeComplete(host: SharedHost, warn: (message: string) => void): Complete | undefined {
  const llm = lookupService(host, 'llm') as LlmLike | undefined
  if (llm === undefined || typeof llm.stream !== 'function') return undefined
  const selection = lookupService(host, 'agentDefaultModel') as { currentSelection?: () => { provider?: string; model?: string } } | undefined
  return async (system: string, user: string): Promise<string> => {
    const picked = selection?.currentSelection?.() ?? {}
    // ⚠️ 这里曾经直接甩给宿主两条裸消息（只有 role/content），宿主 v4 校验
    // 一口咬死：`format v4 message requires a producer-owned source kind`，
    // 而且是在**格式化阶段**炸的——一次提炼能把整个会话带走。
    // 现在统一过 producerMessages()：补齐 `plugin:dsh-shared-memories` 并当场自检。
    const request = {
      ...(picked.provider !== undefined ? { provider: picked.provider } : {}),
      ...(picked.model !== undefined ? { model: picked.model } : {}),
      messages: producerMessages([
        { role: 'system', content: [{ type: 'text', text: system }] },
        { role: 'user', content: [{ type: 'text', text: user }] },
      ]),
    }
    const stream = llm.stream?.(request)
    if (stream === undefined) throw new Error('llm.stream 不可用')
    let text = ''
    for await (const chunk of stream) text += chunkText(chunk)
    if (text.trim() === '') throw new Error('LLM 返回空文本')
    return text
  }
}

/** 读一个会话的完整对话：先走 sessionQuery（含时间与全文），再退回 live session。 */
export async function readSessionTurns(host: SharedHost, sessionId: string, warn: (message: string) => void): Promise<ChatTurn[]> {
  const query = lookupService(host, 'sessionQuery') as SessionQueryLike | undefined
  if (query !== undefined && typeof query.readSession === 'function') {
    try {
      const record = await query.readSession(sessionId)
      const events = record.events ?? []
      const turns = eventsToTurns(events)
      if (turns.length > 0) return turns
    } catch (cause) {
      warn(`读会话事件失败（回退到内存会话）：${cause instanceof Error ? cause.message : String(cause)}`)
    }
  }
  const sessions = lookupService(host, 'sessions') as { get?: (id: string) => SessionLike | undefined } | undefined
  try {
    const session = sessions?.get?.(sessionId)
    if (session === undefined) return []
    if (typeof session.deriveMessages === 'function') return messagesToTurns(session.deriveMessages())
    if (typeof session.snapshotEvents === 'function') return eventsToTurns(session.snapshotEvents())
  } catch (cause) {
    warn(`读活会话失败：${cause instanceof Error ? cause.message : String(cause)}`)
  }
  return []
}

/** 会话列表：控制台让用户挑"要提炼哪个会话"。 */
export function listSessionsFor(host: SharedHost): readonly { sessionId: string; title: string }[] {
  const query = lookupService(host, 'sessionQuery') as SessionQueryLike | undefined
  const live = lookupService(host, 'sessions') as { list?: () => readonly SessionLike[] } | undefined
  const rows: { sessionId: string; title: string }[] = []
  const push = (raw: unknown): void => {
    if (raw === null || typeof raw !== 'object') return
    const record = raw as Record<string, unknown>
    const id = typeof record.sessionId === 'string' ? record.sessionId : typeof record.id === 'string' ? record.id : ''
    if (id === '') return
    const title =
      typeof record.title === 'string' && record.title !== ''
        ? record.title
        : typeof record.displayTitle === 'string' && record.displayTitle !== ''
          ? record.displayTitle
          : `会话 ${id.slice(0, 8)}`
    rows.push({ sessionId: id, title })
  }
  try {
    const liveRows = live?.list?.() ?? []
    for (const row of liveRows) push(row as unknown)
  } catch {
    /* 忽略：拿不到活会话就只用持久化列表 */
  }
  void query
  return rows
}
