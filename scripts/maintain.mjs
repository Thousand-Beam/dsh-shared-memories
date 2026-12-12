#!/usr/bin/env node
/**
 * dsh-shared-memories — 记忆维护（scripts/maintain.mjs）
 * ---------------------------------------------------------------------------
 * 跑一轮整理：去重 / 近似合并 / 遗忘曲线衰减 / 修剪。
 * 和夜间定时任务用的是同一个 Consolidator，所以结果一致、可回滚（全部写 journal）。
 *
 * 用法：
 *   node scripts/maintain.mjs                 # 真跑一轮
 *   node scripts/maintain.mjs --dry-run       # 只出报告，一行都不改
 *   node scripts/maintain.mjs --root <path>   # 指定数据根（默认 ~/.dsh/shared-memories）
 *   node scripts/maintain.mjs --json          # 输出原始 JSON
 *   node scripts/maintain.mjs --quiet         # 只输出最后一行汇总（给自动化任务用）
 *
 * 退出码：0 = 正常（含"没什么可整理"）；1 = 出错。
 * 注意：DSH 正在运行时也能跑（WAL + busy_timeout），只是别和它抢同一秒。
 */

import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

const argv = process.argv.slice(2)
const has = (name) => argv.includes(`--${name}`)
const flag = (name) => {
  const i = argv.indexOf(`--${name}`)
  return i === -1 ? undefined : argv[i + 1]
}

const DRY = has('dry-run')
const JSON_OUT = has('json')
const QUIET = has('quiet')

function expandPath(input) {
  const trimmed = (input ?? '').trim()
  if (!trimmed) return join(homedir(), '.dsh', 'shared-memories')
  if (trimmed === '~') return homedir()
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) return resolve(homedir(), trimmed.slice(2))
  return resolve(trimmed)
}

async function main() {
  const root = expandPath(flag('root'))
  const { openSqliteDriver } = await import('../lib/host/storage/sqlite-driver.js')
  const { Journal } = await import('../lib/shared/journal.js')
  const { Consolidator } = await import('../lib/host/memory/consolidate.js')

  const db = await openSqliteDriver(join(root, 'memory.db'))
  try {
    // 别的进程（DSH 本体）可能正在写：等它一会儿，而不是立刻抛 locked。
    try {
      db.run('PRAGMA busy_timeout = 5000')
    } catch {
      /* 老驱动不支持就跳过 */
    }

    const journal = DRY
      ? { append: async () => ({}) }
      : new Journal({ root, deviceId: (flag('device') ?? 'local').trim() })
    if (!DRY) await journal.open()

    const consolidator = new Consolidator({
      db,
      journal,
      onWarn: (message) => {
        if (!QUIET) process.stderr.write(`! ${message}\n`)
      },
    })

    const report = consolidator.run(undefined, { dryRun: DRY })

    // 整理会写不少页；WAL 不回收的话会一路涨到几十 MB，宿主那边读库越来越慢
    // （实测整理几次后 memory.db-wal 到了 5 MB）。收尾做一次 TRUNCATE 检查点。
    if (!DRY) {
      try {
        db.run('PRAGMA wal_checkpoint(TRUNCATE)')
      } catch {
        /* 宿主正持有快照时检查点会失败，下次再收，不影响正确性 */
      }
    }

    if (JSON_OUT) {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`)
      return
    }

    const summary =
      `扫描 ${report.scanned} 条｜衰减 ${report.decayed}｜去重 ${report.deduped}｜合并 ${report.merged}｜修剪 ${report.pruned}` +
      (DRY ? '（演练，未落库）' : '')

    if (QUIET) process.stdout.write(`${summary}\n`)
    else {
      process.stdout.write(`记忆维护 ${new Date().toISOString()}\n`)
      process.stdout.write(`数据根 ${root}\n`)
      process.stdout.write(`${summary}\n`)
    }
  } finally {
    await db.close?.()
  }
}

main().catch((error) => {
  process.stderr.write(`维护失败：${error instanceof Error ? error.stack ?? error.message : String(error)}\n`)
  process.exitCode = 1
})
