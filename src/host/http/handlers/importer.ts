/**
 * dsh-shared-memories — 导入记忆（POST /import）
 */

import { isSafeScopeToken } from '../../../shared/scope.js'
import type { RequestContext, RouteDefinition } from '../deps.js'
import { ApiError } from '../errors.js'
import { ok, readJson, reqStr, sendJson, str } from '../respond.js'

async function handleImport({ req, res, deps }: RequestContext): Promise<void> {
  const body = await readJson(req)
  const agentId = reqStr(body, 'agentId')
  // V62-22：脏 agentId 此前被 importMemories 静默丢弃，用户以为导入了其实没有——直接 400。
  if (!isSafeScopeToken(agentId)) {
    throw new ApiError('invalid-agent-id', 'agentId 含非法字符，拒绝导入', 400)
  }
  const format = (str(body.format) ?? 'auto') as 'auto' | 'json' | 'markdown'
  const content = str(body.content) ?? ''
  if (!content.trim()) throw new ApiError('empty-content', '导入内容为空')
  deps.barrier.assertWritable('importer')
  const result = await deps.importMemories({ agentId, format, content })
  return sendJson(res, 200, ok(result))
}

const importerRoutes: RouteDefinition[] = [
  { method: 'POST', path: '/import', handle: handleImport },
]

export { importerRoutes }
