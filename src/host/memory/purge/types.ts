/**
 * dsh-shared-memories — 彻底销毁（Hard Delete）的公共契约
 * ---------------------------------------------------------------------------
 * 从 purge.ts 拆出的公共类型与业务错误，供编排器与入口共同引用；
 * 本模块不反向依赖入口，也不依赖任何清理实现。
 */

import type { SqlDriver } from '../../../shared/types.js'

export interface PurgeResult {
  readonly agentId: string
  readonly entities: number
  readonly versions: number
  readonly quarantine: number
  readonly personas: number
  readonly identities: number
  readonly skills: number
  readonly policies: number
  readonly audits: number
  /**
   * 被删掉的宿主会话日志份数（`~/.dsh/sessions/<cwd-slug>/<sessionId>`）。
   * 侧栏那一行来自会话持久化扫描，不删它，销毁完就只剩一个点不开的空壳。
   */
  readonly sessionFiles: number
  /** 被改写过的 journal 文件数（含墓碑写入的那个）。 */
  readonly journals: number
  /** 从 journal 里物理剔除的记录条数。 */
  readonly records: number
  /** 墓碑是否真的落盘。false = 下次 replay 仍可能复活，必须重跑。 */
  readonly tombstone: boolean
  /** 失败明细（人类可读）。非空时抛 `purge-partial`，但进程不会崩。 */
  readonly failures: readonly string[]
}

export interface PurgeOptions {
  readonly db: SqlDriver
  readonly root: string
  readonly workspaceId: string
  readonly agentId: string
  /**
   * 原始会话 id（前端传的 sessionId）。删库/写墓碑按 `agentId`（人格 id），
   * 但删宿主会话日志按这个 id 匹配目录名——继承型会话里目录名是 sessionId，
   * 不是人格 id，按人格 id 匹配会落空（`sessionFiles = 0`，行重启后仍在）。
   */
  readonly sessionId?: string
  readonly clock?: () => number
  readonly onWarn?: (message: string) => void
  /**
   * 宿主状态根（通常是 `~/.dsh`，也就是数据根的上一层）。
   * 给了就删掉这条会话的宿主侧日志 `sessions/<cwd-slug>/<sessionId>`——会话正文的
   * 持久化文件。删掉后宿主重启扫 header 就再也看不到这一行；运行期那一行靠前端
   * archiveSession 归档隐藏，不在这里动 workspace 记账（那会跟宿主内存态打架，
   * 把已归档会话渲染成「未分组」的「未命名」幽灵）。
   */
  readonly hostRoot?: string
}

/**
 * 销毁过程中的**业务**错误。
 *
 * 存在的唯一目的：让"文件被占用"这类事故有一个可被 HTTP 层识别的类别，
 * 而不是变成裸的 `Error: EBUSY` 一路冒到宿主顶层把进程带走。
 */
export class PurgeError extends Error {
  readonly code: string
  /** 已经完成的部分；前端可以据此显示"删了 90%，剩余会在下次开机清掉"。 */
  readonly partial: PurgeResult | undefined

  constructor(code: string, message: string, partial?: PurgeResult) {
    super(message)
    this.name = 'PurgeError'
    this.code = code
    this.partial = partial
  }
}
