/**
 * dsh-shared-memories — 控制台用户画像领域服务
 */

import type { UserProfileDto } from '../../../shared/console-api.js'
import { profileAddress, type UserProfile } from '../../../shared/user-profile.js'
import { UserProfileStore } from '../user-profile.js'
import { auditId } from './audit.js'
import type { ConsoleContext } from './context.js'
import { ConsoleError } from './errors.js'

export function toProfileDto(profile: UserProfile): UserProfileDto {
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

function profileStore(ctx: ConsoleContext): UserProfileStore | undefined {
  return ctx.userProfile?.() ?? (ctx.db ? new UserProfileStore({ db: ctx.db }) : undefined)
}

export function readUserProfile(ctx: ConsoleContext): UserProfileDto {
  const store = profileStore(ctx)
  if (!store) {
    return {
      workspaceId: ctx.workspaceId,
      displayName: '',
      preferredAddress: '',
      address: '',
      notes: '',
      updatedAt: 0,
      updatedBy: '',
    }
  }
  return toProfileDto(store.get(ctx.workspaceId))
}

export interface WriteUserProfileInput {
  displayName?: string | undefined
  preferredAddress?: string | undefined
  notes?: string | undefined
  by?: string | undefined
}

export async function writeUserProfile(
  ctx: ConsoleContext,
  input: WriteUserProfileInput,
): Promise<UserProfileDto> {
  const db = ctx.db
  if (!db) throw new ConsoleError('not-ready', '记忆库尚未就绪', 503)
  const store = profileStore(ctx) as UserProfileStore
  const by = input.by ?? 'user'
  const profile = await store.save(
    ctx.workspaceId,
    {
      displayName: input.displayName ?? '',
      preferredAddress: input.preferredAddress ?? '',
      notes: input.notes ?? '',
    },
    by,
  )
  try {
    db.run(
      `INSERT INTO audit_log (audit_id, workspace_id, agent_id, action, detail, created_at)
       VALUES (?, ?, '', 'user-profile.update', ?, ?)`,
      [
        auditId(),
        ctx.workspaceId,
        JSON.stringify({ address: profileAddress(profile), by }),
        Date.now(),
      ],
    )
  } catch {
    // 审计留痕失败不影响画像保存（与旧行为一致）。
  }
  return toProfileDto(profile)
}
