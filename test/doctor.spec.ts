/**
 * doctor 自检单测（快照计数 vs keep）。
 *
 * 真机事故：rotate 删旧目录失败后快照目录疯狂堆积（348 个），doctor 必须报出来。
 * 现在数据根是单机本地仓库，快照目录全部属于本机，不再按 deviceId 后缀过滤。
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { promisify } from 'node:util'
import { execFile } from 'node:child_process'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'

import { tempRoot } from './helpers/db.js'
import { runDoctor } from '../src/host/doctor.js'

const execFileAsync = promisify(execFile)

async function git(cwd: string, args: readonly string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', [...args], { cwd, windowsHide: true })
  return stdout.trim()
}

async function initRepo(t: Parameters<typeof tempRoot>[0]): Promise<string> {
  const root = await tempRoot(t, 'doctor-')
  await git(root, ['init', '-b', 'main'])
  await git(root, ['config', 'user.email', 'doctor@example.test'])
  await git(root, ['config', 'user.name', 'Doctor'])
  return root
}

test('doctor 快照计数：与 keep 对齐，超出时报堆积', async (t) => {
  const root = await initRepo(t)
  for (let i = 1; i <= 2; i++) await mkdir(join(root, 'snapshots', `snap-00${i}`), { recursive: true })
  const report = await runDoctor({ root, keep: 5 })
  assert.equal(report.environment.snapshots, 2, '2 个快照目录')
  const finding = report.findings.find((f) => f.id === 'snapshots')
  assert.ok(finding, '应产出 snapshots finding')
  assert.equal(finding!.severity, 'ok', '2 个在 keep=5 内，不该报堆积')
})

test('doctor 快照计数：远超 keep 时报 error', async (t) => {
  const root = await initRepo(t)
  for (let i = 1; i <= 10; i++) await mkdir(join(root, 'snapshots', `snap-${i}`), { recursive: true })
  const report = await runDoctor({ root, keep: 5 })
  const finding = report.findings.find((f) => f.id === 'snapshots')
  assert.ok(finding, '应产出 snapshots finding')
  assert.equal(finding!.severity, 'error')
})
