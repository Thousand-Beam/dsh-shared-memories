#!/usr/bin/env node
/**
 * dsh-shared-memories — 压缩快照历史（scripts/compact-history.mjs）
 * ---------------------------------------------------------------------------
 * 快照仓库把每次快照提交成一个 git commit，一天几百次，两个月就能堆到一万多
 * 个 commit、上百 MB 的 pack。但真正要保留的只是"最近的几份快照 + 当前工作树"，
 * 更早的历史只用于追溯，占了 99% 的体积。
 *
 * 这个脚本做一次性的历史压缩：
 *   1. 备份 .git → .git.bak-<时间戳>（可回滚，确认没问题后自己删）
 *   2. orphan 分支重建：工作树原样成为第一个 commit
 *   3. 删掉旧分支指针与 reflog，gc --prune=now
 *
 * 工作树（snapshots/、journal/、state/）一个字节都不动，恢复逻辑也不受影响。
 *
 * 用法：
 *   node scripts/compact-history.mjs --dry-run     # 只看会变成什么样
 *   node scripts/compact-history.mjs               # 真压（自动备份）
 *   node scripts/compact-history.mjs --root <path> # 指定数据根
 *   node scripts/compact-history.mjs --keep-legacy # 保留 .git.bak（默认保留）
 */

import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { cpSync, existsSync } from 'node:fs'

const run = promisify(execFile)
const argv = process.argv.slice(2)
const has = (name) => argv.includes(`--${name}`)
const flag = (name) => {
  const i = argv.indexOf(`--${name}`)
  return i === -1 ? undefined : argv[i + 1]
}

function expandPath(input) {
  const trimmed = (input ?? '').trim()
  if (!trimmed) return join(homedir(), '.dsh', 'shared-memories')
  if (trimmed === '~') return homedir()
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) return resolve(homedir(), trimmed.slice(2))
  return resolve(trimmed)
}

const root = expandPath(flag('root'))
const dry = has('dry-run')

async function git(args) {
  const { stdout } = await run('git', args, { cwd: root, maxBuffer: 32 * 1024 * 1024 })
  return stdout.trim()
}

function human(bytes) {
  const units = ['B', 'KB', 'MB', 'GB']
  let value = bytes
  let i = 0
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024
    i += 1
  }
  return `${value.toFixed(value >= 100 || i === 0 ? 0 : 1)} ${units[i]}`
}

async function main() {
  if (!has('dry-run') && !has('yes')) {
    // 缺省允许直接跑，但先把要动什么说清楚
  }
  const commits = Number(await git(['rev-list', '--count', 'HEAD']))
  const status = await git(['status', '--porcelain'])
  const branch = (await git(['rev-parse', '--abbrev-ref', 'HEAD'])) || 'main'

  process.stdout.write(`数据根 ${root}\n`)
  process.stdout.write(`当前分支 ${branch}｜commit ${commits}｜未提交改动 ${status ? status.split('\n').length : 0} 个文件\n`)

  if (commits <= 1) {
    process.stdout.write('只有一个 commit，不需要压缩。\n')
    return
  }

  if (dry) {
    process.stdout.write(`演练：会把 ${commits} 个 commit 压成 1 个，工作树不变；不备份、不改动。\n`)
    return
  }

  // 1) 未提交改动先提交掉，避免压缩时把工作树当成"新增"
  const ident = ['-c', 'user.name=dsh-shared-memories', '-c', 'user.email=maintain@localhost']
  if (status) {
    await git(['add', '-A'])
    await git([...ident, 'commit', '-m', 'chore: 压缩前保存工作树'])
  }

  // 2) 备份 .git（回滚用；确认无误后可以手动删）
  const stamp = new Date().toISOString().replace(/[:.]/g, '').slice(0, 15)
  const backup = join(root, `.git.bak-${stamp}`)
  if (!existsSync(backup)) {
    cpSync(join(root, '.git'), backup, { recursive: true })
    process.stdout.write(`已备份 ${backup}\n`)
  }

  // 3) orphan 重建：工作树原样成为唯一 commit
  await git(['checkout', '--orphan', '__compacted'])
  await git(['add', '-A'])
  await git([...ident, 'commit', '-m', `chore: 压缩快照历史（${commits} → 1）`])
  await git(['branch', '-M', '__compacted', branch])

  // 3) 清指针与垃圾
  try {
    await git(['reflog', 'expire', '--expire=now', '--all'])
  } catch {
    /* 没有 reflog 就算了 */
  }
  await git(['gc', '--prune=now', '--quiet'])

  const after = Number(await git(['rev-list', '--count', 'HEAD']))
  const stat = await git(['count-objects', '-vH'])
  const sizeLine = stat.split('\n').find((line) => line.startsWith('size-pack')) ?? ''
  process.stdout.write(`完成：commit ${commits} → ${after}｜${sizeLine}\n`)
}

main().catch(async (error) => {
  process.stderr.write(`压缩失败：${error instanceof Error ? error.message : String(error)}\n`)
  process.exitCode = 1
})
