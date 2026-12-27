/**
 * dsh-shared-memories — 用户画像读写（GET/POST /user-profile）
 * ---------------------------------------------------------------------------
 * HTTP 层只做请求解析、可写屏障与响应；画像读写与审计在 memory/console/user-profile.ts。
 */

import { readUserProfile, writeUserProfile } from '../../memory/console/user-profile.js'
import { consoleContext } from '../console-context.js'
import type { RequestContext, RouteDefinition } from '../deps.js'
import { ok, readJson, sendJson, str } from '../respond.js'

function handleReadUserProfile({ res, deps }: RequestContext): void {
  return sendJson(res, 200, ok(readUserProfile(consoleContext(deps))))
}

async function handleWriteUserProfile({ req, res, deps }: RequestContext): Promise<void> {
  const body = await readJson(req)
  deps.barrier.assertWritable('user-profile-edit')
  const profile = await writeUserProfile(consoleContext(deps), {
    displayName: str(body.displayName),
    preferredAddress: str(body.preferredAddress),
    notes: str(body.notes),
    by: str(body.by),
  })
  return sendJson(res, 200, ok(profile))
}

const userProfileRoutes: RouteDefinition[] = [
  { method: 'GET', path: '/user-profile', handle: handleReadUserProfile },
  { method: 'POST', path: '/user-profile', handle: handleWriteUserProfile },
]

export { userProfileRoutes }
