/**
 * dsh-shared-memories — 控制台销毁编排
 * ---------------------------------------------------------------------------
 * 销毁前把会话 id 解析成真正的人格 id，并对两边都做安全令牌校验；
 * 真正删数据仍由注入的 purge 服务完成（跨存储，含快照与 journal）。
 */

import { isSafeScopeToken } from '../../../shared/scope.js'
import type { PurgeResult } from '../purge/types.js'
import type { ConsoleContext } from './context.js'
import { ConsoleError } from './errors.js'
import { resolvePersonaIdOf } from './scope.js'

export async function purgeAgent(ctx: ConsoleContext, agentId: string): Promise<PurgeResult> {
  const purge = ctx.purge
  if (!purge) throw new ConsoleError('purge-unavailable', '销毁服务尚未就绪', 503)
  if (!isSafeScopeToken(agentId)) {
    throw new ConsoleError('invalid-agent-id', '会话 id 含非法字符，拒绝执行')
  }
  const personaId = resolvePersonaIdOf(ctx.db, agentId)
  if (!isSafeScopeToken(personaId)) {
    throw new ConsoleError('invalid-persona-id', '人格 id 含非法字符，拒绝执行')
  }
  return purge({ agentId: personaId, sessionId: agentId })
}
