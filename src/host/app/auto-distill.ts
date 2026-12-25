/**
 * 自动/手动提炼调度：边聊边记的防抖触发、兜底巡场、以及手动深度提炼入口。
 * ---------------------------------------------------------------------------
 * 这些函数都显式接收 host / runtime / warn，不依赖模块级可变状态。
 */

import type { ChatTurn } from '../distill/chunker.js'
import { readSessionTurns, type SharedHost } from './host-bridge.js'
import type { Runtime } from './runtime.js'

/**
 * 自动提炼的防抖间隔。
 *
 * 8 秒的依据：一轮回答落盘后，用户往往还要接着问；隔 8 秒才动手，
 * 既能把"这一轮"完整读到，又不会在连问三句时提炼三次（后一次取消前一次）。
 */
const AUTO_DISTILL_DEBOUNCE_MS = 8000

/** 兜底巡场间隔：事件没送达时，最迟这么久也能把新对话记下来。 */
export const AUTO_SWEEP_MS = 15000

/** 一次巡场最多看几个会话：宁可少记，也不要每 15 秒把几十个会话全读一遍。 */
const AUTO_SWEEP_MAX = 4

/** 只扫最近这么久的活会话（老会话等用户归档时再提炼）。 */
const AUTO_SWEEP_WINDOW_MS = 2 * 60 * 60 * 1000

/**
 * 巡场：把"活着且最近说过话"的会话挨个看一眼，水位之后还有内容就排一次提炼。
 *
 * 这是自动落库的第二条腿。第一条是 `agent/assistant-stream` 事件；但那条走的是
 * agent 作用域的 `events.dispatch`，宿主完全可能把 app 级监听过滤掉（实测风险），
 * 所以必须有一个只依赖 host 服务（`sessionQuery` / `sessions`）的兜底。
 */
export async function sweepLiveSessions(
  host: SharedHost,
  runtime: Runtime,
  warn: (message: string) => void,
): Promise<void> {
  if (!runtime.booted || runtime.distill === undefined || runtime.cursor === undefined) return
  const now = Date.now()
  const candidates: string[] = []
  for (const [agentId, entry] of runtime.liveAgents) {
    if (now - entry.lastSeenAt > AUTO_SWEEP_WINDOW_MS) continue
    for (const sessionId of entry.sessions) {
      if (sessionId === '') continue
      candidates.push(sessionId)
      if (candidates.length >= AUTO_SWEEP_MAX) break
    }
    if (candidates.length >= AUTO_SWEEP_MAX) break
  }
  if (candidates.length === 0) return

  for (const sessionId of candidates) {
    if (runtime.jobs.latestFor(sessionId)?.status === 'running') continue
    if (runtime.autoTimers.has(sessionId)) continue
    try {
      const turns = await readSessionTurns(host, sessionId, warn)
      if (turns.length <= runtime.cursor.get(sessionId)) continue
      scheduleAutoDistill(host, runtime, sessionId, warn)
    } catch (cause) {
      warn(`巡场读会话失败（${sessionId}）：${cause instanceof Error ? cause.message : String(cause)}`)
    }
  }
}

/** 为一个会话排一次自动提炼；同一会话已有待跑任务就重置计时（只跑最后一次）。 */
export function scheduleAutoDistill(
  host: SharedHost,
  runtime: Runtime,
  sessionId: string,
  warn: (message: string) => void,
): void {
  const existing = runtime.autoTimers.get(sessionId)
  if (existing !== undefined) clearTimeout(existing)
  const timer = setTimeout(() => {
    runtime.autoTimers.delete(sessionId)
    void autoDistill(host, runtime, sessionId, warn)
  }, AUTO_DISTILL_DEBOUNCE_MS)
  // 桌面端退出时不该被一个待跑的提炼钉住进程。
  ;(timer as unknown as { unref?: () => void }).unref?.()
  runtime.autoTimers.set(sessionId, timer)
}

/**
 * 增量自动提炼：只提炼水位之后的新内容。
 *
 * 这是"边聊边记"的核心：不加这段，记忆只有一个写入入口 —— 归档。
 * 用户只聊天不归档，`memory_entity` 永远是 0 行，界面上就是"什么都没记住"。
 */
async function autoDistill(
  host: SharedHost,
  runtime: Runtime,
  sessionId: string,
  warn: (message: string) => void,
): Promise<void> {
  const policies = runtime.policies
  const distill = runtime.distill
  const cursor = runtime.cursor
  if (policies === undefined || distill === undefined || cursor === undefined) return

  const policy = policies.get(sessionId, runtime.workspaceId, '')
  // 无痕：一个字都不写。off：用户点过"归档但不记忆"。
  if (policy.ephemeral || policy.archiveMode === 'off') return
  // 手动提炼正在跑：让它跑完，别两路同时写同一批 turn。
  if (runtime.jobs.latestFor(sessionId)?.status === 'running') return

  let turns: readonly ChatTurn[]
  try {
    turns = await readSessionTurns(host, sessionId, warn)
  } catch (cause) {
    warn(`自动提炼读会话失败（${sessionId}）：${cause instanceof Error ? cause.message : String(cause)}`)
    return
  }
  if (turns.length === 0) return
  const from = cursor.get(sessionId)
  if (turns.length <= from) return
  const fresh = turns.slice(from)

  const job = runtime.jobs.start(sessionId, 'incremental')
  try {
    const report = await distill.run({
      sessionId,
      turns: fresh,
      mode: 'incremental',
      onProgress: (progress) => {
        runtime.jobs.progress(job.jobId, {
          phase: progress.phase,
          detail: progress.detail,
          chunk: progress.chunk,
          total: progress.total,
          turns: progress.turns,
          written: progress.written,
        })
      },
    })
    runtime.jobs.finish(job.jobId, report)
    // 只有真跑完才推进水位：失败/跳过的下一轮会重试同一批内容。
    // skipped 也算"没提炼"：策略在排队期间被切到无痕/off 时，这段内容不能白白跨过去。
    if (!report.skipped) cursor.set(sessionId, runtime.workspaceId, turns.length)
  } catch (cause) {
    runtime.jobs.fail(job.jobId, cause)
    warn(`自动提炼失败（${sessionId}）：${cause instanceof Error ? cause.message : String(cause)}`)
  }
}

/**
 * 启动一次提炼（可被 HTTP 手动触发，也可被 `workspace/session-stop` 自动触发）。
 *
 * 立刻返回 jobId 而不是 await：深度重读可能几十秒，HTTP 挂着会超时，
 * 前端也无法在中途显示进度。真正的进度走 `runtime.jobs`。
 */
export function startDistill(
  host: SharedHost,
  runtime: Runtime,
  sessionId: string,
  mode: 'incremental' | 'deep',
  warn: (message: string) => void,
): { jobId: string } {
  const job = runtime.jobs.start(sessionId, mode)
  void (async () => {
    try {
      if (runtime.distill === undefined) throw new Error('提炼服务尚未就绪')
      runtime.jobs.progress(job.jobId, { phase: 'reading', detail: '正在深度重读全部对话…' })
      const turns = await readSessionTurns(host, sessionId, warn)
      runtime.jobs.progress(job.jobId, { phase: 'reading', detail: `已读到 ${turns.length} 条消息`, turns: turns.length })
      const report = await runtime.distill.run({
        sessionId,
        turns,
        mode,
        onProgress: (progress) => {
          runtime.jobs.progress(job.jobId, {
            phase: progress.phase,
            detail: progress.detail,
            chunk: progress.chunk,
            total: progress.total,
            turns: progress.turns,
            written: progress.written,
          })
        },
      })
      runtime.jobs.finish(job.jobId, report)
      // 手动/归档提炼已经把整段读完，水位抬到顶，避免自动提炼重复跑一遍。
      runtime.cursor?.set(sessionId, runtime.workspaceId, turns.length)
    } catch (cause) {
      runtime.jobs.fail(job.jobId, cause)
      warn(`提炼失败（${sessionId}）：${cause instanceof Error ? cause.message : String(cause)}`)
    }
  })()
  return { jobId: job.jobId }
}
