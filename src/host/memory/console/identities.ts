/**
 * dsh-shared-memories — 控制台身份绑定领域服务
 * ---------------------------------------------------------------------------
 * 读「人格 → 会话」绑定总览；写侧支持 bind（显式改绑）与 split（把一个会话
 * 拆成独立人格）。默认把 agentId 绑到同名人格，分叉点由 PersonaIdentityStore 管。
 */

import type { IdentityBundle } from '../../../shared/console-api.js'
import { isSafeScopeToken } from '../../../shared/scope.js'
import { PersonaIdentityStore } from '../persona-identity.js'
import type { ConsoleContext } from './context.js'
import { ConsoleError } from './errors.js'

function identityStore(ctx: ConsoleContext): PersonaIdentityStore | undefined {
  return ctx.identity?.() ?? (ctx.db ? new PersonaIdentityStore({ db: ctx.db }) : undefined)
}

export function readIdentities(ctx: ConsoleContext): IdentityBundle {
  const empty: IdentityBundle = { workspaceId: ctx.workspaceId, personas: [], sessions: [] }
  const store = identityStore(ctx)
  if (!store) return empty
  try {
    return {
      workspaceId: ctx.workspaceId,
      personas: store.personas(ctx.workspaceId).map((p) => ({
        personaId: p.personaId,
        sessionCount: p.sessionCount,
        lastSeenAt: p.lastSeenAt,
      })),
      sessions: store
        .all()
        .filter((item) => item.workspaceId === ctx.workspaceId)
        .map((item) => ({
          agentId: item.agentId,
          personaId: item.personaId,
          boundAt: item.boundAt,
          lastSeenAt: item.lastSeenAt,
        })),
    }
  } catch {
    return empty
  }
}

export interface WriteIdentityInput {
  agentId: string
  action?: string | undefined
  personaId?: string | undefined
}

export async function writeIdentity(
  ctx: ConsoleContext,
  input: WriteIdentityInput,
): Promise<IdentityBundle> {
  const store = identityStore(ctx)
  if (!store) throw new ConsoleError('db-unavailable', '记忆库尚未就绪', 503)
  if (!isSafeScopeToken(input.agentId)) {
    throw new ConsoleError('invalid-agent-id', 'agentId 含非法字符，拒绝写入')
  }
  const action = input.action ?? 'bind'
  if (action === 'split') {
    await store.bindTo(input.agentId, ctx.workspaceId, input.agentId, 'user')
    return readIdentities(ctx)
  }
  const personaId = input.personaId || store.resolve(input.agentId)
  if (!isSafeScopeToken(personaId)) {
    throw new ConsoleError('invalid-persona-id', 'personaId 含非法字符，拒绝写入')
  }
  await store.bindTo(input.agentId, ctx.workspaceId, personaId, 'user')
  return readIdentities(ctx)
}
