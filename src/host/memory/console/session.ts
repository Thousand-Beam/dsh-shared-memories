/**
 * dsh-shared-memories — 控制台会话策略领域服务
 * ---------------------------------------------------------------------------
 * 会话级策略（无痕 / 归档模式）。无痕会话开启时顺手清掉该会话在落库管道的
 * 残留登记行，并给一条告警。
 */

import type { ArchiveMode, SessionPolicyDto } from '../../../shared/session-policy.js'
import {
  isArchiveMode,
  normalizePolicyInput,
  toPolicyDto,
} from '../../../shared/session-policy.js'
import { isSafeScopeToken } from '../../../shared/scope.js'
import { forgetSessionTraces } from '../session-policy.js'
import type { SessionPolicyStore } from '../session-policy.js'
import type { ConsoleContext } from './context.js'
import { ConsoleError } from './errors.js'

function requirePolicies(ctx: ConsoleContext): SessionPolicyStore {
  const store = ctx.policies?.()
  if (!store) throw new ConsoleError('policies-unavailable', '会话策略尚未就绪', 503)
  return store
}

export function readSessionPolicy(
  ctx: ConsoleContext,
  sessionId: string,
  agentId: string,
): SessionPolicyDto {
  const store = requirePolicies(ctx)
  return toPolicyDto(store.get(sessionId, ctx.workspaceId, agentId))
}

export interface WriteSessionPolicyInput {
  sessionId: string
  ephemeral?: unknown
  archiveMode?: unknown
  agentId?: string | undefined
}

export function writeSessionPolicy(
  ctx: ConsoleContext,
  input: WriteSessionPolicyInput,
): SessionPolicyDto {
  const store = requirePolicies(ctx)
  const policyAgentId = input.agentId ?? ''
  const policyInput = normalizePolicyInput({
    ephemeral:
      input.ephemeral === true ? true : input.ephemeral === false ? false : undefined,
    ...(isArchiveMode(input.archiveMode) ? { archiveMode: input.archiveMode as ArchiveMode } : {}),
  })
  if (policyAgentId !== '' && !isSafeScopeToken(policyAgentId)) {
    throw new ConsoleError('invalid-agent-id', 'agentId 含非法字符，拒绝写入')
  }
  const policy = store.set(input.sessionId, ctx.workspaceId, policyInput, policyAgentId)
  if (policy.ephemeral) {
    const db = ctx.db
    const removed = db === undefined ? 0 : forgetSessionTraces(db, ctx.workspaceId, input.sessionId)
    if (removed > 0) {
      ctx.onWarn?.(`无痕会话 ${input.sessionId} 创建时残留的 ${removed} 行登记已清除`)
    }
  }
  return toPolicyDto(policy)
}

export function listEphemeralSessions(ctx: ConsoleContext): { ephemeral: string[] } {
  const store = requirePolicies(ctx)
  return { ephemeral: store.ephemeralSessions(ctx.workspaceId) }
}

export function listSessions(ctx: ConsoleContext): { sessionId: string; title: string }[] {
  return [...(ctx.sessions?.() ?? [])]
}
