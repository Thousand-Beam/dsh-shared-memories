/**
 * dsh-shared-memories — 记忆列表、情感纠错、忘记与编辑
 * ---------------------------------------------------------------------------
 * HTTP 层只做请求解析、可写屏障与响应；查询/校验/编排在 memory/console/memories.ts。
 */

import {
  editMemory,
  fixMemoryEmotion,
  forgetMemory,
  listMemories,
} from '../../memory/console/memories.js'
import { ConsoleError } from '../../memory/console/errors.js'
import { consoleContext } from '../console-context.js'
import type { RequestContext, RouteDefinition } from '../deps.js'
import { num, ok, readJson, reqStr, sendJson, str } from '../respond.js'

function handleListMemories({ res, deps, url }: RequestContext): void {
  const query = url.searchParams
  const result = listMemories(consoleContext(deps), {
    agentId: query.get('agentId') ?? '',
    text: query.get('q') ?? '',
    kinds: (query.get('kinds') ?? '').split(',').filter(Boolean),
    emotions: (query.get('emotions') ?? '').split(',').filter(Boolean),
    trustMin: Number(query.get('trustMin') ?? '0'),
    limit: Number(query.get('limit') ?? '60'),
    global: query.get('global') === '1',
  })
  return sendJson(res, 200, ok(result))
}

async function handleEmotion({ req, res, deps }: RequestContext): Promise<void> {
  const body = await readJson(req)
  if (!deps.fixEmotion) {
    throw new ConsoleError('emotion-unavailable', '情感纠错服务尚未就绪', 503)
  }
  deps.barrier.assertWritable('emotion-fix')
  const result = await fixMemoryEmotion(consoleContext(deps), {
    versionId: reqStr(body, 'versionId'),
    label: str(body.label) ?? '',
    subject: str(body.subject) ?? null,
    trigger: str(body.trigger) ?? null,
    intensity: num(body.intensity) ?? null,
    agentId: str(body.agentId),
  })
  return sendJson(res, 200, ok(result))
}

async function handleMemoryForget({ req, res, deps }: RequestContext): Promise<void> {
  const body = await readJson(req)
  if (!deps.forgetMemory) {
    throw new ConsoleError('forget-unavailable', '记忆删除服务尚未就绪', 503)
  }
  deps.barrier.assertWritable('memory-forget')
  const result = await forgetMemory(consoleContext(deps), {
    entityId: reqStr(body, 'entityId'),
    agentId: str(body.agentId) ?? 'default',
  })
  return sendJson(res, 200, ok(result))
}

async function handleMemoryEdit({ req, res, deps }: RequestContext): Promise<void> {
  const body = await readJson(req)
  if (!deps.editMemory) {
    throw new ConsoleError('edit-unavailable', '记忆编辑服务尚未就绪', 503)
  }
  deps.barrier.assertWritable('memory-edit')
  const result = await editMemory(consoleContext(deps), {
    entityId: reqStr(body, 'entityId'),
    agentId: str(body.agentId) ?? 'default',
    text: reqStr(body, 'text'),
  })
  return sendJson(res, 200, ok(result))
}

const memoriesRoutes: RouteDefinition[] = [
  { method: 'GET', path: '/memories', handle: handleListMemories },
  { method: 'POST', path: '/emotion', handle: handleEmotion },
  { method: 'POST', path: '/memory/forget', handle: handleMemoryForget },
  { method: 'POST', path: '/memory/edit', handle: handleMemoryEdit },
]

export { memoriesRoutes }
