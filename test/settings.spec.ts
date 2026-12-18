/**
 * 设置覆盖层（v0.6.12）
 * ---------------------------------------------------------------------------
 * 这一层要保证的矛盾是：**面板能改，但配置文件不动**。所以每条断言都围绕
 * "读回来的东西是不是我刚才写的那一个"，而不是"接口返回 200 就算过"。
 *
 * 四类用例：
 *   ① 校验：越界/错类型一律当没设过（手滑的逗号不能把插件拦在门外）
 *   ② 往返：写进 settings-overrides.json 再读出来，值要对得上
 *   ③ 坏文件：JSON 坏了 / 键是历史残留 → 空表，不抛
 *   ④ 路由：POST 越界 → 400；`null` → 恢复默认（文件里那个键真的消失）
 */

import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import {
  SettingsError,
  loadOverrides,
  mergePatch,
  normalizeValue,
  parsePatch,
  resolveValues,
  saveOverrides,
} from '../src/host/settings-overrides.js'
import {
  API_PREFIX,
  registerRoutes,
  type MemoriesApiDeps,
  type SettingsPayload,
  type WebServerLike,
} from '../src/host/http/routes.js'

async function tempDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'dsm-settings-'))
}

test('① 校验：越界与错类型一律返回 undefined', () => {
  assert.equal(normalizeValue('snapshot.keep', 5), 5)
  assert.equal(normalizeValue('snapshot.keep', 0), undefined, '低于下限')
  assert.equal(normalizeValue('snapshot.keep', 51), undefined, '高于上限')
  assert.equal(normalizeValue('snapshot.keep', 3.7), 3, '小数向下截断')
  assert.equal(normalizeValue('snapshot.keep', '5'), undefined, '字符串不是数字')
  assert.equal(normalizeValue('isolation.allowGlobalSearch', true), true)
  assert.equal(normalizeValue('isolation.allowGlobalSearch', 'true'), undefined)
})

test('② 往返：写进去的值读回来一致，未知键被丢弃', async () => {
  const root = await tempDir()
  try {
    saveOverrides(root, {
      'snapshot.intervalSec': 600,
      'snapshot.keep': 9,
      // 故意塞一个不在白名单里的键（历史版本残留）。
      ['legacy.key' as never]: 1,
    })
    const loaded = loadOverrides(root)
    assert.deepEqual(loaded.values, { 'snapshot.intervalSec': 600, 'snapshot.keep': 9 })

    const raw = JSON.parse(await readFile(join(root, 'settings-overrides.json'), 'utf8')) as {
      version: number
      values: Record<string, unknown>
    }
    assert.equal(raw.version, 1)
    assert.equal(raw.values['legacy.key'], undefined, '白名单外的键不落盘')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('③ 坏文件：JSON 坏了 / values 不是对象 → 当没有（不抛）', async () => {
  const broken = await tempDir()
  const weird = await tempDir()
  try {
    await writeFile(join(broken, 'settings-overrides.json'), '{"values": {', 'utf8')
    assert.deepEqual(loadOverrides(broken).values, {})

    await writeFile(join(weird, 'settings-overrides.json'), '{"values": 42}', 'utf8')
    assert.deepEqual(loadOverrides(weird).values, {})
  } finally {
    await rm(broken, { recursive: true, force: true })
    await rm(weird, { recursive: true, force: true })
  }
})

test('④ parsePatch：null 表示恢复默认，越界抛 SettingsError', () => {
  // null 必须活着传到下层：它就是"把这条从覆盖层删掉"的信号。
  assert.deepEqual(parsePatch({ 'snapshot.keep': null }).patch, { 'snapshot.keep': null })
  assert.deepEqual(parsePatch({ 'snapshot.keep': 7, unknown: 1 }).patch, { 'snapshot.keep': 7 })
  assert.equal(parsePatch({ 'snapshot.keep': 7, unknown: 1 }).recognized, 1, '只数认得的键')
  assert.equal(parsePatch({ unknown: 1 }).recognized, 0, '空提交要能被识别出来，别去重写文件')
  assert.throws(() => parsePatch({ 'snapshot.keep': 999 }), (error: unknown) => {
    return error instanceof SettingsError && error.code === 'bad-setting-value'
  })
})

test('⑥ 合并与解析：null 删键、未知名忽略、生效值回落基线', () => {
  const baseline = {
    'snapshot.intervalSec': 300,
    'snapshot.keep': 5,
    'memory.consolidate.intervalMinutes': 60,
    'isolation.allowGlobalSearch': false,
  } as const
  const merged = mergePatch(
    { 'snapshot.keep': 9, 'snapshot.intervalSec': 600 },
    { 'snapshot.keep': null, unknown: 42 } as never,
  )
  assert.deepEqual(merged, { 'snapshot.intervalSec': 600 }, 'null 删键、未知键不进来')
  assert.deepEqual(
    resolveValues(baseline, merged),
    { ...baseline, 'snapshot.intervalSec': 600 },
    '缺的键回落基线',
  )
  assert.deepEqual(resolveValues(baseline, {}), { ...baseline }, '没有覆盖时就是配置文件本身')
})

/**
 * 路由级：真的起一个 http 服务、真的 fetch 过去。
 * 只验 GET 结构与 POST 的 400/200/null 三态——值怎么落到 config 上由 ② 覆盖。
 */
async function startSettingsServer(root: string): Promise<{
  base: string
  server: Server
  close: () => Promise<void>
}> {
  let handler: ((req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => unknown) | null =
    null
  const webServer: WebServerLike = {
    register: (route) => {
      handler = route.handler
      return () => {
        handler = null
      }
    },
  }

  const read = (): SettingsPayload => {
    const baseline: SettingsPayload['baseline'] = {
      'snapshot.intervalSec': 300,
      'snapshot.keep': 5,
      'memory.consolidate.intervalMinutes': 60,
      'isolation.allowGlobalSearch': false,
    }
    const stored = loadOverrides(root).values
    return {
      values: resolveValues(baseline, stored),
      baseline,
      // 与生产一致：按"文件里有没有这个键"判定，而不是比数值。
      overridden: Object.keys(stored) as SettingsPayload['overridden'],
      specs: [
        { key: 'snapshot.intervalSec', kind: 'int', min: 30, max: 86_400, label: '间隔', hint: '' },
        { key: 'snapshot.keep', kind: 'int', min: 1, max: 50, label: '保留', hint: '' },
      ],
    }
  }

  const deps = {
    barrier: { assertWritable: () => undefined },
    readSettings: read,
    updateSettings: (patch: Parameters<NonNullable<MemoriesApiDeps['updateSettings']>>[0]) => {
      const next = mergePatch(loadOverrides(root).values, patch)
      if (Object.keys(patch).length > 0) saveOverrides(root, next)
      return read()
    },
  } as unknown as MemoriesApiDeps

  const server = createServer((req, res) => {
    if (!handler) {
      res.statusCode = 404
      res.end()
      return
    }
    void handler(req, res)
  })
  registerRoutes(webServer, deps)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as AddressInfo).port
  return {
    base: `http://127.0.0.1:${port}${API_PREFIX}`,
    server,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  }
}

test('⑤ 路由：GET 有基线；POST 越界 400、正常 200、null 恢复默认', async () => {
  const root = await tempDir()
  const { base, close } = await startSettingsServer(root)
  try {
    const initial = (await (await fetch(`${base}/settings`)).json()) as { data: SettingsPayload }
    assert.equal(initial.data.values['snapshot.keep'], 5)
    assert.deepEqual(initial.data.overridden, [])

    const bad = await fetch(`${base}/settings`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ 'snapshot.keep': 999 }),
    })
    assert.equal(bad.status, 400, '越界必须是 400，不能静默截断')

    const good = await fetch(`${base}/settings`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ 'snapshot.keep': 9 }),
    })
    assert.equal(good.status, 200)
    const applied = (await good.json()) as { data: SettingsPayload }
    assert.equal(applied.data.values['snapshot.keep'], 9)
    assert.deepEqual(applied.data.overridden, ['snapshot.keep'])

    const reset = await fetch(`${base}/settings`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ 'snapshot.keep': null }),
    })
    assert.equal(reset.status, 200)
    const afterReset = (await reset.json()) as { data: SettingsPayload }
    assert.equal(afterReset.data.values['snapshot.keep'], 5, '恢复默认应回到基线')
    assert.deepEqual(afterReset.data.overridden, [], '覆盖名单要清空')
    assert.deepEqual(loadOverrides(root).values, {}, '文件里那条键要真的消失')

    // 存成"等于基线"的值也算覆盖：否则这个键会变成删不掉的僵尸键，
    // 界面上连「恢复默认」都不给，用户永远不知道自己覆盖过。
    const same = await fetch(`${base}/settings`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ 'snapshot.keep': 5 }),
    })
    assert.equal(same.status, 200)
    assert.deepEqual(((await same.json()) as { data: SettingsPayload }).data.overridden, ['snapshot.keep'])

    // 全是不认得的键：200，但文件一个字节都不该动。
    const before = await readFile(join(root, 'settings-overrides.json'), 'utf8')
    const unknown = await fetch(`${base}/settings`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ legacy: 1 }),
    })
    assert.equal(unknown.status, 200)
    assert.equal(await readFile(join(root, 'settings-overrides.json'), 'utf8'), before)
  } finally {
    await close()
    await rm(root, { recursive: true, force: true })
  }
})
