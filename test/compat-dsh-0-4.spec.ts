/**
 * DSH 0.4 宿主契约回归：一次性补全、事件信封、取消归档、HTTP 鉴权声明与安装清单。
 * 这些点在 0.4.0-rc.1 的真实类型/源码里逐条核对过；用最小假宿主钉住，防止以后改回去。
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

import { chunkText, detachSessionFromWorkspaces, makeComplete, streamFailureOf, type SharedHost } from '../src/host/app/host-bridge.js'
import { eventsToTurns } from '../src/host/distill/messages.js'
import { registerRoutes } from '../src/host/http/routes.js'
import type { MemoriesApiDeps, WebServerLike } from '../src/host/http/deps.js'

function fakeHost(services: Record<string, unknown>): SharedHost {
  return {
    effect: () => () => {},
    on: () => () => {},
    reflect: { get: (name) => services[name] },
    systemPrompt: { section: () => () => {} },
  }
}

test('makeComplete：0.4 请求形状（provider/model/system + identity-free user）；只拼正文 delta', async () => {
  const seen: unknown[] = []
  const host = fakeHost({
    agentDefaultModel: { currentSelection: () => ({ provider: 'deepseek', model: 'deepseek-chat' }) },
    llm: {
      stream: (request: unknown) => {
        seen.push(request)
        return (async function* () {
          yield { type: 'block-start', index: 0, block: { type: 'text' } }
          yield { type: 'reasoning-delta', index: 0, text: '这段思考不能混进提炼结果' }
          yield { type: 'text-delta', index: 0, text: '[{"kind":"fact",' }
          yield { type: 'text-delta', index: 0, text: '"text":"用 0.4"}]' }
          yield { type: 'finish', reason: { kind: 'stop' } }
        })()
      },
    },
  })
  const complete = makeComplete(host, () => {})
  assert.ok(complete)
  const out = await complete('系统提示', '用户内容')
  assert.equal(out, '[{"kind":"fact","text":"用 0.4"}]')
  assert.equal(seen.length, 1)
  const req = seen[0] as Record<string, unknown>
  assert.equal(req.provider, 'deepseek')
  assert.equal(req.model, 'deepseek-chat')
  assert.equal(req.system, '系统提示')
  assert.deepEqual(req.messages, [{ role: 'user', content: [{ type: 'text', text: '用户内容' }] }])
  const messages = req.messages as Array<Record<string, unknown>>
  assert.equal(messages.some((m) => m.role === 'system'), false, '系统提示不能再塞成 messages 里的 role=system')
  assert.equal('id' in (messages[0] ?? {}), false, 'RequestUserInput 不带持久消息 id')
  assert.equal('source' in (messages[0] ?? {}), false, 'RequestUserInput 不带 producer source')
})

test('makeComplete：finish 的 error / aborted 必须抛错，不能把半截正文当成功', async () => {
  const run = (reason: unknown) => {
    const host = fakeHost({
      agentDefaultModel: { currentSelection: () => ({ provider: 'p', model: 'm' }) },
      llm: {
        stream: () =>
          (async function* () {
            yield { type: 'text-delta', index: 0, text: '半截' }
            yield { type: 'finish', reason }
          })(),
      },
    })
    const complete = makeComplete(host, () => {})
    assert.ok(complete)
    return complete('s', 'u')
  }
  await assert.rejects(run({ kind: 'error', failure: { code: 'rate_limit', status: 429, message: 'too many requests' } }), /LLM 调用失败（rate_limit HTTP 429）：too many requests/)
  await assert.rejects(run({ kind: 'aborted' }), /LLM 调用被中止/)
  assert.match(streamFailureOf({ type: 'finish', reason: { kind: 'stop' } })?.message ?? '', /^$/)
})

test('makeComplete：没有默认模型、无正文、空正文都抛给上层走启发式兜底', async () => {
  const noModel = makeComplete(fakeHost({ llm: { stream: () => (async function* () {})() } }), () => {})
  assert.ok(noModel)
  await assert.rejects(noModel('s', 'u'), /没有可用的默认模型/)

  const onlyReasoning = makeComplete(
    fakeHost({
      agentDefaultModel: { currentSelection: () => ({ provider: 'p', model: 'm' }) },
      llm: {
        stream: () =>
          (async function* () {
            yield { type: 'reasoning-delta', index: 0, text: '只有思考' }
            yield { type: 'finish', reason: { kind: 'stop' } }
          })(),
      },
    }),
    () => {},
  )
  assert.ok(onlyReasoning)
  await assert.rejects(onlyReasoning('s', 'u'), /LLM 返回空文本/)
  assert.equal(chunkText({ type: 'reasoning-delta', text: 'x' }), '')
  assert.equal(chunkText({ type: 'text-delta', text: '正文' }), '正文')
})

test('eventsToTurns：0.4 的 system/developer 在 data.message，assistant/tool 仍在 data.message', () => {
  const turns = eventsToTurns([
    { type: 'user/message', seq: 1, data: { role: 'user', content: [{ type: 'text', text: '问一句' }] } },
    { type: 'system/message', seq: 2, data: { turn: 0, step: 0, message: { role: 'system', content: [{ type: 'text', text: '系统约束' }] } } },
    { type: 'developer/message', seq: 3, data: { turn: 0, step: 0, message: { role: 'developer', content: [{ type: 'text', text: '开发者提示' }] } } },
    { type: 'assistant/message', seq: 4, data: { turn: 0, step: 1, stream: 'final', message: { role: 'assistant', content: [{ type: 'text', text: '回答' }] } } },
    { type: 'tool/result', seq: 5, data: { turn: 0, step: 2, message: { role: 'tool', content: [{ type: 'text', text: '工具结果' }] } } },
  ])
  assert.deepEqual(
    turns.map((turn) => [turn.role, turn.text]),
    [
      ['user', '问一句'],
      ['system', '系统约束'],
      ['system', '开发者提示'],
      ['assistant', '回答'],
      ['tool', '工具结果'],
    ],
  )
})

test('detachSessionFromWorkspaces：0.4 只在 registry 顶层 unarchive 一次，再逐 workspace detach', async () => {
  const calls: string[] = []
  const n = await detachSessionFromWorkspaces(
    {
      unarchiveSession: (id: string) => void calls.push(`unarchive-top:${id}`),
      list: () => [
        {
          unarchiveSession: () => {
            throw new Error('不应该再调用实体上的旧 unarchiveSession')
          },
          detachSession: async (id: string) => void calls.push(`detach:a:${id}`),
        },
        { detachSession: async (id: string) => void calls.push(`detach:b:${id}`) },
      ],
    },
    's-1',
    () => {},
  )
  assert.equal(n, 2)
  assert.deepEqual(calls, ['unarchive-top:s-1', 'detach:a:s-1', 'detach:b:s-1'])
})

test('HTTP 路由同时声明 0.4 的 auth:required 与旧宿主的 policy:token-write', () => {
  let captured: Record<string, unknown> | undefined
  const web = {
    register: (route: Record<string, unknown>) => {
      captured = route
      return () => {}
    },
  }
  registerRoutes(web as unknown as WebServerLike, {} as MemoriesApiDeps)
  assert.equal(captured?.kind, 'prefix')
  assert.equal(captured?.path, '/dsh/shared-memories')
  assert.equal(captured?.auth, 'required')
  assert.equal(captured?.policy, 'token-write')
})

test('安装清单声明支持 DSH 0.4.0-rc.1 及以上 0.4，顶层 engines.dsh 与 dsh.engines.dsh、peer 一致', async () => {
  const pkgPath = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'package.json')
  const pkg = JSON.parse((await readFile(pkgPath, 'utf8')).replace(/^\uFEFF/, '')) as {
    engines?: { node?: string; dsh?: string }
    dsh?: { engines?: { dsh?: string } }
    peerDependencies?: Record<string, string>
  }
  assert.equal(pkg.engines?.dsh, '>=0.4.0-rc.1 <0.5.0')
  assert.equal(pkg.dsh?.engines?.dsh, '>=0.4.0-rc.1 <0.5.0')
  assert.equal(pkg.peerDependencies?.['@deepseek-ai/dsh'], '>=0.4.0-rc.1 <0.5.0')
})
