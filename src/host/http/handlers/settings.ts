/**
 * dsh-shared-memories — 设置读写（GET /settings、POST /settings）
 */

import { SettingsError, parsePatch, type SettingKey, type SettingValue } from '../../settings-overrides.js'
import type { RequestContext, RouteDefinition } from '../deps.js'
import { ApiError } from '../errors.js'
import { ok, readJson, sendJson } from '../respond.js'

function handleReadSettings({ res, deps }: RequestContext): void {
  const read = deps.readSettings
  if (!read) throw new ApiError('settings-unavailable', '设置服务尚未就绪', 503)
  return sendJson(res, 200, ok(read()))
}

async function handleUpdateSettings({ req, res, deps }: RequestContext): Promise<void> {
  const update = deps.updateSettings
  if (!update) throw new ApiError('settings-unavailable', '设置服务尚未就绪', 503)
  deps.barrier.assertWritable('settings-update')
  const body = await readJson(req)
  let patch: Partial<Record<SettingKey, SettingValue | null>>
  let recognized = 0
  try {
    const parsed = parsePatch(body)
    patch = parsed.patch
    recognized = parsed.recognized
  } catch (error) {
    if (error instanceof SettingsError) throw new ApiError(error.code, error.message, 400)
    throw error
  }
  // 一个认得的键都没有：别去重写文件，直接把当前值回给前端。
  if (recognized === 0) return sendJson(res, 200, ok(update({})))
  try {
    return sendJson(res, 200, ok(update(patch)))
  } catch (error) {
    // 落盘失败：内存没动，返回 500 让页面保留草稿，而不是假装成功。
    throw new ApiError(
      'settings-write-failed',
      `写入设置失败：${error instanceof Error ? error.message : String(error)}`,
      500,
    )
  }
}

const settingsRoutes: RouteDefinition[] = [
  { method: 'GET', path: '/settings', handle: handleReadSettings },
  { method: 'POST', path: '/settings', handle: handleUpdateSettings },
]

export { settingsRoutes }
