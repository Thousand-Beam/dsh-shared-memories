/**
 * doctor 自检单测（本地副本快照）：干净根、数量阈值、副本缺失/改大小、旧 Git 快照目录。
 */

import assert from 'node:assert/strict'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'

import { runDoctor } from '../src/host/doctor.js'
import { SnapshotEngine } from '../src/host/snapshot/engine.js'
import { snapshotFilesPath } from '../src/host/snapshot/manifest.js'
import { tempRoot } from './helpers/db.js'

const DEVICE = 'devDoctor'
const JOURNAL_PATH = `journal/devices/${DEVICE}/2026-01-15.jsonl`

async function makeRoot(t: Parameters<typeof tempRoot>[0], snapshots: number) {
  const root = await tempRoot(t, 'doctor-')
  await mkdir(join(root, 'journal', 'devices', DEVICE), { recursive: true })
  await writeFile(join(root, JOURNAL_PATH), '{"op":"entity.upsert","seq":1}\n', 'utf8')
  let clock = Date.UTC(2026, 0, 15, 3, 0, 0)
  const engine = new SnapshotEngine({
    root,
    deviceId: DEVICE,
    keep: 100,
    clock: () => clock++,
    collectState: () => ({ agents: [] }),
  })
  const ids: string[] = []
  for (let i = 0; i < snapshots; i += 1) {
    const result = await engine.snapshot('manual')
    ids.push(result.manifest.snapshotId)
  }
  return { root, ids }
}

test('doctor：干净的本地副本根通过，数量与字节统计正确', async (t) => {
  const { root, ids } = await makeRoot(t, 2)
  const report = await runDoctor({ root, keep: 3 })
  assert.equal(report.ok, true)
  assert.equal(report.summary.error, 0)
  assert.equal(report.environment.snapshots, 2)
  assert.equal(report.environment.dataRoot, root)
  assert.ok(report.environment.snapshotBytes > 0)
  const check = report.findings.find((item) => item.id === 'snapshots')
  assert.equal(check?.severity, 'ok')
  assert.ok(check?.detail.includes('keep=3'))
  assert.ok(ids.length === 2)
})

test('doctor：数量超过 keep 只告警，超过 keep+3 才报错', async (t) => {
  const { root: warnRoot } = await makeRoot(t, 4)
  const warn = await runDoctor({ root: warnRoot, keep: 3 })
  assert.equal(warn.findings.find((item) => item.id === 'snapshots')?.severity, 'warn')
  assert.equal(warn.ok, true)

  const { root: errorRoot } = await makeRoot(t, 7)
  const error = await runDoctor({ root: errorRoot, keep: 3 })
  assert.equal(error.findings.find((item) => item.id === 'snapshots')?.severity, 'error')
  assert.equal(error.ok, false)
})

test('doctor：快照副本缺失或大小不符会判损坏', async (t) => {
  const { root, ids } = await makeRoot(t, 1)
  const snapshotId = ids[0]!
  const payload = join(snapshotFilesPath(root, snapshotId), ...JOURNAL_PATH.split('/'))

  await writeFile(payload, '{"op":"tampered"}\n', 'utf8')
  const wrongSize = await runDoctor({ root, keep: 3 })
  assert.equal(wrongSize.ok, false)
  assert.equal(wrongSize.findings.find((item) => item.id === 'snapshots')?.severity, 'error')
  assert.match(wrongSize.findings.find((item) => item.id === 'snapshots')?.detail ?? '', /大小不符/)

  await rm(payload)
  const missing = await runDoctor({ root, keep: 3 })
  assert.equal(missing.ok, false)
  assert.match(missing.findings.find((item) => item.id === 'snapshots')?.detail ?? '', /文件缺失/)
})

test('doctor：无清单的旧 Git 快照目录只提示、不报错也不删除', async (t) => {
  const { root } = await makeRoot(t, 1)
  await mkdir(join(root, 'snapshots', 'legacy-abc'), { recursive: true })
  const report = await runDoctor({ root, keep: 3 })
  assert.equal(report.ok, true)
  assert.equal(report.findings.find((item) => item.id === 'legacy-snapshots')?.severity, 'ok')
  assert.equal(report.environment.snapshots, 1)
})
