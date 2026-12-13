import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { clearGateMarker, readGateMarker, writeGateMarker } from '../src/host/snapshot/gate-marker.js'

test('闸门标记：写进去能原样读出来，清掉之后读不到', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsm-gate-'))
  try {
    assert.equal(await readGateMarker(root), undefined, '没写过时不该有标记')

    const marker = { at: 1_797_000_000_000, sessions: ['session-a', 'session-b'], reason: 'ephemeral-leak' }
    await writeGateMarker(root, marker)
    const read = await readGateMarker(root)
    assert.equal(read?.at, marker.at)
    assert.deepEqual(read?.sessions, marker.sessions)
    assert.equal(read?.reason, 'ephemeral-leak')

    // 标记落在 .git/ 下：这是"本机此刻被谁挡着"的运行期状态，不该进快照、
    // 也不该同步到别的设备（两台机器各自算各自的闸门）。
    const raw = await readFile(join(root, '.git', 'dsh-snapshot-gate.json'), 'utf8')
    assert.match(raw, /ephemeral-leak/)

    await clearGateMarker(root)
    assert.equal(await readGateMarker(root), undefined)
    // 重复清不算错：闸门每次放行都会调一次。
    await clearGateMarker(root)
    assert.equal(await readGateMarker(root), undefined)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('闸门标记：坏文件与缺字段一律当没被挡住，不能因为一个坏文件停掉备份', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsm-gate-bad-'))
  try {
    const bad = join(root, '.git', 'dsh-snapshot-gate.json')
    await mkdir(join(root, '.git'), { recursive: true })

    await writeFile(bad, '{ this is not json', 'utf8')
    assert.equal(await readGateMarker(root), undefined)

    await writeFile(bad, JSON.stringify({ sessions: ['x'] }), 'utf8')
    assert.equal(await readGateMarker(root), undefined, '没有 at 的标记视为无效')

    // sessions 里混进非字符串时只保留字符串，不整份丢弃。
    await writeFile(bad, JSON.stringify({ at: 1, sessions: ['ok', 7, null], reason: 3 }), 'utf8')
    const marker = await readGateMarker(root)
    assert.deepEqual(marker?.sessions, ['ok'])
    assert.equal(marker?.reason, 'ephemeral-leak')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
