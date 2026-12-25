/**
 * 快照触发器与夜间整理节流：把原先散在 apply 闭包里的定时器/防抖状态收进一个显式对象。
 * ---------------------------------------------------------------------------
 * 一个 apply() 创建一个 coordinator；interval timer 与 lastConsolidateAt 都是它内部的
 * 闭包状态，不放在模块顶层。snapshotNow / maybeConsolidate / startIntervalTimer /
 * applyInterval / clearIntervalTimer 的语义与顺序与原 index.ts 完全一致。
 */

import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { Config as SharedConfig } from '../../config.js'
import type { RestoreBarrier } from '../snapshot/barrier.js'
import type { SnapshotTrigger } from '../snapshot/manifest.js'
import type { SharedHost } from './host-bridge.js'
import type { Runtime } from './runtime.js'

export interface SnapshotCoordinator {
  /** 关机/退出前的强制快照；多次触发由 `snapshotInFlight` 合并成一次。 */
  snapshotNow(trigger: SnapshotTrigger): Promise<unknown>
  /** V62-03：夜间整理节流调用（24 小时最多跑一次……现为可配间隔）。 */
  maybeConsolidate(): void
  startIntervalTimer(): void
  /** 设置页改了 snapshot.intervalSec 后重挂定时器。 */
  applyInterval(seconds: number): void
  /** 卸载清理：停掉 interval timer。 */
  clearIntervalTimer(): void
}

export function createSnapshotCoordinator(
  host: SharedHost,
  runtime: Runtime,
  config: SharedConfig,
  barrier: RestoreBarrier,
  warn: (message: string) => void,
): SnapshotCoordinator {
  const root = runtime.root

  /**
   * journal 目录指纹（总字节 + 最新 mtime）。
   *
   * 空闲快照原来只看"离上次快照过了多久"，于是人坐在那儿不动、agent 反复 idle 时，
   * 它每 30 秒就 commit 一次空快照——两天攒了 4896 个快照目录、6251 个 commit。
   * 有指纹就能问一句"这段时间真的写过东西吗"，没写就安静跳过。
   */
  const journalPrint = async (): Promise<string> => {
    try {
      let bytes = 0
      let newest = 0
      const walk = async (dir: string, depth: number): Promise<void> => {
        if (depth > 3) return
        const entries = await readdir(dir, { withFileTypes: true })
        for (const entry of entries) {
          const full = join(dir, entry.name)
          if (entry.isDirectory()) {
            await walk(full, depth + 1)
            continue
          }
          const info = await stat(full)
          bytes += info.size
          if (info.mtimeMs > newest) newest = info.mtimeMs
        }
      }
      await walk(join(root, 'journal', 'devices'), 0)
      return `${bytes}:${Math.round(newest)}`
    } catch {
      return ''
    }
  }

  let intervalTimer: ReturnType<typeof setInterval> | undefined
  let lastConsolidateAt = 0

  /** 关机/退出前的强制快照；多次触发由 `snapshotInFlight` 合并成一次。 */
  const snapshotNow = async (trigger: SnapshotTrigger): Promise<unknown> => {
    if (!runtime.snapshots) return undefined
    // 触发开关（终审 P2-11）：shutdown/manual 是可关闭的触发源，配置里关了就不落盘。
    if (trigger === 'shutdown' && !config.snapshot.triggers.shutdown) return undefined
    if (trigger === 'manual' && !config.snapshot.triggers.manual) return undefined
    if (barrier.phase !== 'ready') {
      warn(`恢复未就绪（${barrier.phase}），跳过 ${trigger} 快照`)
      return undefined
    }
    // 合并判重要放在巡检之前：N 个 agent/disposed 同时收尾时，不能每个都去扫一遍全库。
    if (runtime.snapshotInFlight) return runtime.snapshotInFlight

    // 空闲快照额外加一道"有没有新东西"的判断：没写新记忆就不提交空快照。
    const run = (async () => {
      const printBefore = trigger === 'idle' ? await journalPrint() : ''
      if (trigger === 'idle' && printBefore !== '' && printBefore === runtime.journalPrint) {
        runtime.lastSnapshotAt = Date.now()
        return undefined
      }
      // 写闸门：先让已排队的 journal 写入落盘，再在闸门内完成 capture→commit，
      // 防止 manifest 里的 sha256 与 git add -A 实际提交的磁盘内容脱节。
      const journal = runtime.journal
      try {
        if (journal) await journal.flush()
      } catch (cause) {
        // flush 失败不能把 snapshotInFlight 变成 rejected promise：三处 `void snapshotNow(...)`
        // 会把它冒成 unhandled rejection，node 直接按错误退出。
        warn(`快照前 flush journal 失败：${cause instanceof Error ? cause.message : String(cause)}`)
      }
      const snapshot = () => runtime.snapshots!.snapshot(trigger)
      return (journal ? journal.withGate(snapshot) : snapshot())
        .then(async (result) => {
          runtime.lastSnapshotAt = Date.now()
          runtime.journalPrint = await journalPrint()
          host.logger?.info?.(
            `[shared-memories] 快照完成 ${result.tag}（${result.manifest.totals.files} 个文件）`,
          )
          return result
        })
        .catch((error: unknown) => {
          warn(`快照失败（${trigger}）：${error instanceof Error ? error.message : String(error)}`)
          // 失败也刷新防抖水位：否则 idle 快照失败一次后 lastSnapshotAt 停在旧值，
          // session/flush 每次都判定"已过防抖期"→ 疯狂重试快照，git 操作拖死 agent
          //（真机事故：思考 5 分钟无响应，关掉插件才恢复）。
          runtime.lastSnapshotAt = Date.now()
          // 手动保存必须把失败冒到 /save：否则前端收到 200 {"snapshotId":""} 假成功，
          // 用户以为漫游已落地，实际一次都没推上去。
          if (trigger === 'manual') throw error
          return undefined
        })
    })()

    runtime.snapshotInFlight = run.finally(() => {
      runtime.snapshotInFlight = undefined
    })
    const result = await runtime.snapshotInFlight
    return result
  }

  /**
   * V62-03：夜间整理节流调用。24 小时最多跑一次——consolidator.run() 是全库
   * Jaccard 比较（O(n²)），每个 interval 周期（默认 5 分钟）都跑会把机器拖垮。
   * 失败只告警不降级：整理是「优化」，不是「正确性」，正确性由 journal 保证。
   */
  const maybeConsolidate = (): void => {
    const consolidator = runtime.consolidator
    if (!consolidator || !config.memory.consolidate.enabled) return
    const now = Date.now()
    // v0.6.8：间隔可配（默认 60 分钟）。之前硬编码 24 小时，一天只整理一次，
    // 而写入速率是每小时几十条——整理永远追不上。
    const intervalMs = Math.max(5, config.memory.consolidate.intervalMinutes) * 60_000
    if (now - lastConsolidateAt < intervalMs) return
    lastConsolidateAt = now
    try {
      const report = consolidator.run()
      if (report.deduped + report.merged + report.pruned + report.decayed > 0) {
        warn(
          `夜间整理：扫描 ${report.scanned} 条，去重 ${report.deduped}，合并 ${report.merged}，衰减 ${report.decayed}，修剪 ${report.pruned}`,
        )
      }
    } catch (cause) {
      warn(`夜间整理失败（下次重试）：${cause instanceof Error ? cause.message : String(cause)}`)
    }
  }

  const startIntervalTimer = (): void => {
    if (intervalTimer) return
    intervalTimer = setInterval(() => {
      void snapshotNow('interval')
      maybeConsolidate()
    }, Math.max(30, runtime.intervalSec) * 1000)
    if (typeof intervalTimer === 'object' && 'unref' in intervalTimer) intervalTimer.unref()
  }

  const applyInterval = (seconds: number): void => {
    runtime.intervalSec = seconds
    if (intervalTimer) {
      clearInterval(intervalTimer)
      intervalTimer = undefined
    }
    if (config.snapshot.triggers.interval) startIntervalTimer()
  }

  const clearIntervalTimer = (): void => {
    if (intervalTimer) clearInterval(intervalTimer)
    intervalTimer = undefined
  }

  return { snapshotNow, maybeConsolidate, startIntervalTimer, applyInterval, clearIntervalTimer }
}
