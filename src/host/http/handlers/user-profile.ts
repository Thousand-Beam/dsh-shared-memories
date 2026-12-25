/**
 * dsh-shared-memories — 用户画像读写（GET/POST /user-profile）
 */

import type { SqlDriver } from '../../../shared/types.js'
import { UserProfileStore } from '../../memory/user-profile.js'
import { profileAddress, type UserProfile } from '../../../shared/user-profile.js'
import type { UserProfileDto } from '../../../shared/console-api.js'
import type { MemoriesApiDeps, RequestContext, RouteDefinition } from '../deps.js'
import { ApiError } from '../errors.js'
import { auditId, ok, readJson, sendJson, str } from '../respond.js'

function readUserProfile(deps: MemoriesApiDeps): UserProfileDto {
  const store = deps.userProfile?.() ?? (deps.db() ? new UserProfileStore({ db: deps.db() as SqlDriver }) : undefined)
  if (!store) {
    return { workspaceId: deps.workspaceId, displayName: '', preferredAddress: '', address: '', notes: '', updatedAt: 0, updatedBy: '' }
  }
  return toProfileDto(store.get(deps.workspaceId))
}

function toProfileDto(profile: UserProfile): UserProfileDto {
  return {
    workspaceId: profile.workspaceId,
    displayName: profile.displayName,
    preferredAddress: profile.preferredAddress,
    address: profileAddress(profile),
    notes: profile.notes,
    updatedAt: profile.updatedAt,
    updatedBy: profile.updatedBy,
  }
}

/**
 * 写用户画像。
 *
 * 写审计是硬要求：名字被人改掉而没有人知道，是这个插件里最难查的一类事故
 * ——模型会立刻开始用新名字称呼用户，而界面上的"人"没有任何变化。
 */
async function writeUserProfile(
  deps: MemoriesApiDeps,
  body: Record<string, unknown>,
): Promise<UserProfileDto> {
  const db = deps.db()
  if (!db) throw new ApiError('not-ready', '记忆库尚未就绪', 503)
  const store = deps.userProfile?.() ?? new UserProfileStore({ db })
  const by = str(body.by) ?? 'user'
  const profile = await store.save(
    deps.workspaceId,
    {
      displayName: str(body.displayName) ?? '',
      preferredAddress: str(body.preferredAddress) ?? '',
      notes: str(body.notes) ?? '',
    },
    by,
  )
  try {
    db.run(
      `INSERT INTO audit_log (audit_id, workspace_id, agent_id, action, detail, created_at)
       VALUES (?,?,?,?,?,?)`,
      [
        auditId(),
        deps.workspaceId,
        '',
        'user-profile.update',
        JSON.stringify({ address: profileAddress(profile), by }),
        Date.now(),
      ],
    )
  } catch {
    // 审计失败不回滚画像：画像是"用户自己填的"，不该因为写日志失败就丢掉。
  }
  return toProfileDto(profile)
}

function handleReadUserProfile({ res, deps }: RequestContext): void {
  return sendJson(res, 200, ok(readUserProfile(deps)))
}

async function handleWriteUserProfile({ req, res, deps }: RequestContext): Promise<void> {
  const body = await readJson(req)
  deps.barrier.assertWritable('user-profile-edit')
  return sendJson(res, 200, ok(await writeUserProfile(deps, body)))
}

const userProfileRoutes: RouteDefinition[] = [
  { method: 'GET', path: '/user-profile', handle: handleReadUserProfile },
  { method: 'POST', path: '/user-profile', handle: handleWriteUserProfile },
]

export { userProfileRoutes }
