/**
 * dsh-shared-memories — HTTP 错误模型与领域错误映射
 */

// 值导入：错误映射要靠 instanceof。域错误一旦漏成 500，前端就分不清
// "你参数错了"和"插件炸了"——这两种情况在 UI 上必须长得不一样。
import { RestoreBlockedError, RestoreStateError } from '../snapshot/barrier.js'
import { SnapshotError } from '../snapshot/engine.js'
import { RestoreError } from '../snapshot/restore.js'
import { GitCommandError } from '../snapshot/git.js'
import { PitfallError } from '../memory/pitfall.js'
import { PurgeError } from '../memory/purge.js'
import { ConsoleError } from '../memory/console/errors.js'
import { ScopeViolation } from '../../shared/scope.js'

class ApiError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status = 400,
  ) {
    super(message)
    this.name = 'ApiError'
  }
}

/**
 * 域错误 → HTTP 状态码。
 *
 * 这一层存在的理由：`RestoreBlockedError` 曾经一路冒到 catch 里被当成 500，
 * 前端只能显示"请求失败"——用户根本不知道"是恢复还没完成，等一下就好"。
 * 状态码是协议的一部分，必须按语义给，不能一律 500。
 */
function statusOf(error: unknown): { status: number; code: string } {
  if (error instanceof ApiError) return { status: error.status, code: error.code }
  // 控制台领域错误自带语义化状态码（400/404/422/503…），原样写回响应。
  if (error instanceof ConsoleError) return { status: error.status, code: error.code }
  // 越界访问一律 403：这既不是参数错，也不是服务端错。
  if (error instanceof ScopeViolation) return { status: 403, code: error.code }
  // 423 Locked：恢复未 ready 时整库只读，"锁着"比"不可用"更准确。
  if (error instanceof RestoreBlockedError) return { status: 423, code: error.code }
  if (error instanceof RestoreStateError) return { status: 409, code: error.code }
  if (error instanceof SnapshotError) {
    return { status: error.code === 'snapshot-not-found' ? 404 : 400, code: error.code }
  }
  if (error instanceof GitCommandError) return { status: 400, code: error.code }
  if (error instanceof RestoreError) return { status: 409, code: error.code }
  if (error instanceof PitfallError) {
    return { status: error.code === 'pitfall-not-found' ? 404 : 400, code: error.code }
  }
  // 销毁只做了一半（文件被占用 / 库只读）：409 而不是 500。
  // 前端据 code 能显示"残留会在下次开机 replay 时清掉，请重跑一次"。
  if (error instanceof PurgeError) return { status: 409, code: error.code }
  return { status: 500, code: 'request-failed' }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export { ApiError, statusOf, describe }
