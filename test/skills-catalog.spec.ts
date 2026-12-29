/**
 * 已安装技能目录（技能区的只读数据源）
 * ---------------------------------------------------------------------------
 * 这里测的是宿主 `skills.list()` 与服务端 DTO 之间的那道适配：
 *   - 脏条目 / 重复 id / 怪字符串不能把页面打崩；
 *   - 宿主服务缺失、provider 抛错必须降级成 available:false，而不是让整页 500；
 *   - GET /skills 的 view（绑定 + 目录）能把绑定表与目录合在一起。
 */

import assert from 'node:assert/strict'
import test from 'node:test'
import type { ConsoleContext } from '../src/host/memory/console/context.js'
import {
  normalizeInstalledSkills,
  readInstalledSkills,
  readSkillsView,
} from '../src/host/memory/console/skills.js'
import { SkillRegistry } from '../src/host/memory/skill-registry.js'
import { renderBoundSkillLines } from '../src/shared/skills.js'
import { openTestDb } from './helpers/db.js'

const WORKSPACE = 'ws-skills-catalog'
const DEVICE = 'dev-skills-catalog'

function context(overrides: Partial<ConsoleContext> = {}): ConsoleContext {
  return {
    db: undefined,
    workspaceId: WORKSPACE,
    deviceId: DEVICE,
    allowGlobalSearch: false,
    globalSearchTtlMs: 600_000,
    snapshotKeep: 5,
    ...overrides,
  }
}

test('normalizeInstalledSkills：只收合法 id，去重排序，缺省 invocation 视为可用', () => {
  const items = normalizeInstalledSkills([
    { name: 'office', description: '  处理 Office 文档  ', source: 'bundled', invocation: { modelInvocable: false } },
    { name: 'office', description: '重复项应被后者覆盖', source: 'project' },
    { skillId: 'dsh-doc', description: 123, whenToUse: '查 DSH 事实' },
    { name: 'bad id with spaces' },
    { name: '   ' },
    null,
    { name: 'apple-design', source: 'bundled', invocation: { userInvocable: false } },
  ])
  assert.deepEqual(
    items.map((item) => item.skillId),
    ['apple-design', 'dsh-doc', 'office'],
  )
  const office = items.find((item) => item.skillId === 'office')
  assert.equal(office?.description, '重复项应被后者覆盖')
  assert.equal(office?.source, 'project')
  assert.equal(office?.modelInvocable, true)
  const dshDoc = items.find((item) => item.skillId === 'dsh-doc')
  assert.equal(dshDoc?.description, '')
  assert.equal(dshDoc?.whenToUse, '查 DSH 事实')
  const apple = items.find((item) => item.skillId === 'apple-design')
  assert.equal(apple?.userInvocable, false)
  assert.deepEqual(normalizeInstalledSkills('not-an-array'), [])
})

test('readInstalledSkills：把工作区根目录传给宿主 list，服务缺失/抛错都降级', async () => {
  let seenCwd: string | undefined
  const ok = await readInstalledSkills(
    context({
      workspaceRoot: 'C:/work/project',
      skillsCatalog: () => ({
        async list(options) {
          seenCwd = options?.cwd
          return [{ name: 'dsh-doc', description: '文档', source: 'bundled' }]
        },
      }),
    }),
  )
  assert.equal(seenCwd, 'C:/work/project')
  assert.equal(ok.available, true)
  assert.deepEqual(ok.items.map((item) => item.skillId), ['dsh-doc'])

  assert.deepEqual(await readInstalledSkills(context()), { available: false, items: [] })
  const warned: string[] = []
  const broken = await readInstalledSkills(
    context({
      skillsCatalog: () => ({
        async list() {
          throw new Error('provider offline')
        },
      }),
      onWarn: (message) => warned.push(message),
    }),
  )
  assert.deepEqual(broken, { available: false, items: [] })
  assert.equal(warned.length, 1)
  assert.match(warned[0] ?? '', /provider offline/)
})

test('readSkillsView：绑定表与目录合并返回，技能段渲染与绑定状态一致', async (t) => {
  const db = await openTestDb(t)
  if (!db) return
  const registry = new SkillRegistry({ db })
  await registry.bind(
    { workspaceId: WORKSPACE, agentId: 'lead', deviceId: DEVICE },
    { skillId: 'dsh-doc', version: '1.0.0', enabled: true },
  )
  await registry.bind(
    { workspaceId: WORKSPACE, agentId: 'lead', deviceId: DEVICE },
    { skillId: 'office', enabled: false },
  )
  const view = await readSkillsView(
    context({
      db,
      skills: () => registry,
      workspaceRoot: '',
      skillsCatalog: () => ({
        async list() {
          return [
            { name: 'office', description: 'Office 文档', source: 'bundled' },
            { name: 'dsh-doc', description: 'DSH 文档', source: 'bundled' },
          ]
        },
      }),
    }),
    'lead',
  )
  assert.equal(view.agentId, 'lead')
  assert.equal(view.items.length, 2)
  assert.equal(view.catalog.available, true)
  assert.deepEqual(view.catalog.items.map((item) => item.skillId), ['dsh-doc', 'office'])
  assert.deepEqual(renderBoundSkillLines(view.items), [
    '- `dsh-doc` 1.0.0',
    '- `office` · 已停用',
  ])
})
