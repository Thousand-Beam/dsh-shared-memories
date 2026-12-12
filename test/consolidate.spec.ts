/**
 * 夜间整理（Consolidator）的行为测试
 * ---------------------------------------------------------------------------
 * 三个断言点，对应三件危险的事：
 *   1. 同文重复 → 只留一条，其余标 merged（**不是删除**：删了就没法回溯）
 *   2. 近似重复（Jaccard ≥ 阈值）→ 同样合并，且幸存者的 supersedes 指向被并入者
 *   3. 低权重 + 长期未召回 → forgotten，并且活跃版本被关闭（时间树不能留"永远有效"的尸体）
 *
 * 另外单独验 dryRun：预览一次不能改任何一行数据——UI 上"预览整理结果"就靠它。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Consolidator, jaccard, normalizeText, tokens } from '../src/host/memory/consolidate.js'
import { Journal } from '../src/shared/journal.js'
import { openTestDb, tempRoot } from './helpers/db.js'

const WS = 'ws-consolidate'
const AGENT = 'lead'
const DAY = 86_400_000

async function seed(
  db: NonNullable<Awaited<ReturnType<typeof openTestDb>>>,
  rows: readonly {
    id: string
    kind: string
    subject: string
    text: string
    salience?: number
    trust?: number
    updatedAt?: number
    lastRecalledAt?: number
  }[],
): Promise<void> {
  for (const row of rows) {
    const at = row.updatedAt ?? Date.now()
    db.run(
      `INSERT INTO memory_entity (entity_id, workspace_id, agent_id, kind, subject_key, canonical,
        salience, trust, status, content_hash, created_at, updated_at, device_id, last_recalled_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [
        row.id,
        WS,
        AGENT,
        row.kind,
        row.subject,
        row.subject,
        row.salience ?? 0.6,
        row.trust ?? 0.6,
        'active',
        `hash-${row.id}`,
        at,
        at,
        'dev-a',
        row.lastRecalledAt ?? at,
      ],
    )
    db.run(
      `INSERT INTO memory_version (version_id, entity_id, seq, valid_from, valid_until, text,
        emo_subject, emo_trigger, emo_label, emo_intensity, emo_confidence,
        source_session_id, source_seq_start, source_seq_end, distill_status, distill_model,
        supersedes, author, device_id, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [`ver-${row.id}`, row.id, 1, at, null, row.text, '', '', 'neutral', 0.2, 0.9, '', 0, 0, 'raw', '', null, 'user', 'dev-a', at],
    )
  }
}

test('同文重复只留一条，其余标 merged 而不是删掉', async (t) => {
  const db = await openTestDb(t)
  if (!db) return
  const root = await tempRoot(t)
  const journal = new Journal({ root, deviceId: 'dev-a' })
  await journal.open()

  await seed(db, [
    { id: 'e1', kind: 'fact', subject: 'project.lang', text: '这个项目用 TypeScript 写。', trust: 0.9 },
    { id: 'e2', kind: 'fact', subject: 'project.lang2', text: '这个项目用  TypeScript 写', trust: 0.5 },
    { id: 'e3', kind: 'fact', subject: 'project.db', text: '数据库用 SQLite 物化视图。' },
  ])

  const report = new Consolidator({ db, journal }).run({ workspaceId: WS, agentId: AGENT })

  assert.equal(report.deduped + report.merged, 1, '应该只合并掉一条')
  const statuses = db.all<{ entity_id: string; status: string }>(
    `SELECT entity_id, status FROM memory_entity ORDER BY entity_id`,
  )
  const byId = Object.fromEntries(statuses.map((row) => [row.entity_id, row.status]))
  // trust 高的那条留下（0.9 vs 0.5），另一条被并入。
  assert.equal(byId.e1, 'active')
  assert.equal(byId.e2, 'merged')
  assert.equal(byId.e3, 'active', '不相干的记忆绝不能被顺手合并')

  // 幸存者要能说清"我合并了谁"
  const keeper = db.one<{ supersedes: string | null }>(
    `SELECT supersedes FROM memory_version WHERE entity_id = 'e1' AND valid_until IS NULL`,
  )
  assert.equal(keeper?.supersedes, 'e2')
})

test('低权重且长期未召回的实体被 forgotten，活跃版本同时关闭', async (t) => {
  const db = await openTestDb(t)
  if (!db) return
  const root = await tempRoot(t)
  const journal = new Journal({ root, deviceId: 'dev-a' })
  await journal.open()

  const old = Date.now() - 120 * DAY
  await seed(db, [
    { id: 'faded', kind: 'episode', subject: 'one-off', text: '很久以前的一次无意义寒暄。', salience: 0.05, updatedAt: old, lastRecalledAt: old },
    { id: 'fresh', kind: 'fact', subject: 'keep', text: '仍然重要的结论。', salience: 0.9 },
  ])

  const report = new Consolidator({ db, journal }).run({ workspaceId: WS, agentId: AGENT })
  assert.equal(report.pruned, 1)

  const faded = db.one<{ status: string }>(`SELECT status FROM memory_entity WHERE entity_id = 'faded'`)
  assert.equal(faded?.status, 'forgotten')
  const active = db.one<{ valid_until: number | null }>(
    `SELECT valid_until FROM memory_version WHERE entity_id = 'faded' AND valid_until IS NULL`,
  )
  assert.equal(active, undefined, '忘了就要关版本，不能留一条"永远有效"的记录')

  const fresh = db.one<{ status: string }>(`SELECT status FROM memory_entity WHERE entity_id = 'fresh'`)
  assert.equal(fresh?.status, 'active')
})

test('dryRun 只出报告，一行都不改', async (t) => {
  const db = await openTestDb(t)
  if (!db) return
  const root = await tempRoot(t)
  const journal = new Journal({ root, deviceId: 'dev-a' })
  await journal.open()

  await seed(db, [
    { id: 'd1', kind: 'fact', subject: 'a', text: '同一句话' },
    { id: 'd2', kind: 'fact', subject: 'b', text: '同一句话' },
  ])

  const report = new Consolidator({ db, journal }).run({ workspaceId: WS, agentId: AGENT }, { dryRun: true })
  assert.equal(report.dryRun, true)
  assert.ok(report.deduped + report.merged >= 1, '预览也要算出"本来会合并几条"')

  const untouched = db.all<{ status: string }>(`SELECT status FROM memory_entity`)
  assert.deepEqual(
    untouched.map((row) => row.status),
    ['active', 'active'],
    'dryRun 动数据就等于"预览"变成了"执行"',
  )
})

test('P2-9：合并判决写 entity.merge journal 记录', async (t) => {
  const db = await openTestDb(t)
  if (!db) return
  const root = await tempRoot(t)
  const journal = new Journal({ root, deviceId: 'dev-a' })
  await journal.open()

  await seed(db, [
    { id: 'm1', kind: 'fact', subject: 'p.a', text: '重复的事实内容', trust: 0.9 },
    { id: 'm2', kind: 'fact', subject: 'p.b', text: '重复的事实内容', trust: 0.5 },
  ])

  const report = new Consolidator({ db, journal }).run({ workspaceId: WS, agentId: AGENT })
  assert.ok(report.deduped + report.merged >= 1, '同文必须触发一次合并')

  await journal.flush()
  const records = await journal.readMerged()
  const merge = records.find((record) => record.op === 'entity.merge')
  assert.ok(merge, '合并必须写 entity.merge 记录，否则换机后 loser 又活回来')
  assert.equal(merge.entityId, 'm2', 'loser 是 trust 低的那条')
  assert.equal(merge.mergedInto, 'm1', 'keeper 是 trust 高的那条')
  assert.equal(merge.workspaceId, WS)
  assert.equal(merge.agentId, AGENT)
})

test('T5：Consolidator journal.append 失败上报 onWarn，不产生 unhandledRejection', async (t) => {
  const db = await openTestDb(t)
  if (!db) return

  await seed(db, [
    { id: 't5a', kind: 'fact', subject: 'p.t5a', text: '完全相同的句子。', trust: 0.9 },
    { id: 't5b', kind: 'fact', subject: 'p.t5b', text: '完全相同的句子。', trust: 0.5 },
  ])

  // mock：append 总是 reject（模拟磁盘满 / IO 错误）。
  const failingJournal = {
    append: async () => {
      throw new Error('disk full')
    },
  } as unknown as Journal

  const warns: string[] = []
  const consolidator = new Consolidator({ db, journal: failingJournal, onWarn: (m) => warns.push(m) })

  // 监听 unhandledRejection：修复前 void journal.append() 丢弃 reject 会触发这里，
  // 修复后 .catch 处理掉就不会触发。
  let unhandled: unknown = null
  const handler = (reason: unknown) => {
    unhandled = reason
  }
  process.on('unhandledRejection', handler)
  try {
    const report = consolidator.run({ workspaceId: WS, agentId: AGENT })
    assert.equal(report.deduped + report.merged, 1, '同文必须触发一次合并')
    // 等一个宏任务让 unhandledRejection（若有）有机会触发。
    await new Promise((r) => setTimeout(r, 30))
    assert.equal(unhandled, null, 'journal.append 失败不应产生 unhandledRejection')
    assert.ok(warns.length > 0, 'journal.append 失败应上报 onWarn')
  } finally {
    process.off('unhandledRejection', handler)
  }
})

test('长期未召回的记忆会被衰减并最终修剪（v0.6.8 遗忘曲线）', async (t) => {
  const db = await openTestDb(t)
  if (!db) return
  const root = await tempRoot(t)
  const journal = new Journal({ root, deviceId: 'dev-a' })
  await journal.open()

  const old = Date.now() - 100 * DAY
  await seed(db, [
    { id: 'old', kind: 'fact', subject: 'legacy.one', text: '一百天前记下的旧事实。', updatedAt: old, lastRecalledAt: old },
    { id: 'fresh', kind: 'fact', subject: 'legacy.two', text: '今天刚记下的新事实。' },
  ])

  const consolidator = new Consolidator({ db, journal })
  const report = consolidator.run({ workspaceId: WS, agentId: AGENT })

  assert.equal(report.decayed, 1, '只有那条一百天没被召回的应该被衰减')
  const rows = db.all<{ entity_id: string; salience: number; status: string }>(
    `SELECT entity_id, salience, status FROM memory_entity ORDER BY entity_id`,
  )
  const byId = Object.fromEntries(rows.map((row) => [row.entity_id, row]))
  const oldRow = byId.old
  const freshRow = byId.fresh
  assert.ok(oldRow, '旧条目应该还在库里（forgotten 不是删除）')
  assert.ok(freshRow, '新条目应该还在库里')
  assert.ok(oldRow.salience < 0.15, `旧条目 salience 应降到阈值以下，实际 ${oldRow.salience}`)
  assert.equal(oldRow.status, 'forgotten', '跌破阈值且 90 天未召回 → forgotten')
  assert.equal(freshRow.salience, 0.6, '新条目不该被动')
  assert.equal(freshRow.status, 'active')

  // 幂等：同样的时间点再跑一次，不该继续往下掉。
  const again = consolidator.run({ workspaceId: WS, agentId: AGENT })
  assert.equal(again.decayed, 0, '重复整理不该二次衰减')
})

/**
 * 差分测试（v0.6.9）：前缀过滤聚类必须和暴力聚类给出同一个分组
 * ---------------------------------------------------------------------------
 * `#clusterBucket` 把候选集从「整桶」缩到「前缀命中的几条」。这类优化最典型
 * 的失效方式不是崩溃，而是**悄悄漏掉某个相似对**——分组变小、本该合并的没
 * 合并，账面上一切正常。所以这里拿老实现（逐个比对、纯 O(n²)）当参照系，
 * 用同一批数据跑一遍，比较两边得到的分组是否完全一致。
 * 只比对分组，不比对谁当幸存者：那是 pickKeeper 的职责，另有测试覆盖。
 */
test('差分：前缀过滤聚类与暴力聚类分组完全一致', async (t) => {
  const db = await openTestDb(t)
  if (!db) return
  const root = await tempRoot(t)
  const journal = new Journal({ root, deviceId: 'dev-a' })
  await journal.open()

  const GATE = 0.92
  // 固定词表拼句子，制造三档数据：完全同文、少一段的近似、毫不相干。
  const subjects = ['部署', '排序', '缓存', '路由', '鉴权', '日志', '快照', '迁移']
  const verbs = ['使用', '改成', '保留', '禁用', '合并', '拆分', '复用', '替换']
  const objects = ['SQLite', 'WAL 模式', '增量快照', '前缀过滤', '事件循环', '异步队列', '内存索引', '时间树']
  const tails = ['，重启后生效', '，已在本地验证', '，等发版再确认', '，暂时保留', '']

  const texts: string[] = []
  for (let i = 0; i < 96; i++) {
    const s = subjects[i % subjects.length]
    const v = verbs[(i * 3) % verbs.length]
    const o = objects[(i * 5) % objects.length]
    const tail = tails[i % tails.length]
    texts.push(`${s}${i % 7 === 0 ? '这块' : ''}${v} ${o}${tail}。`)
  }
  // 精确重复：同文不同 subject，走 exact 快路径。
  const base = texts.slice()
  for (let i = 0; i < 12; i++) texts.push(base[i] ?? '')
  // 近似：整句里换掉一个字。中文按二元组切词，换一个字打掉两个 bigram，
  // 长句下 Jaccard 仍在 0.92 以上——这类「正文不同但几乎相同」只有真算
  // jaccard 才能合并，正是前缀过滤最容易漏掉的那一支。
  const longWords = ['部署', '排序', '缓存', '路由', '鉴权', '日志', '快照', '迁移', '索引', '队列', '事务', '回放']
  const longLine = (i: number): string =>
    Array.from({ length: 22 }, (_, k) => longWords[(i + k * 5) % longWords.length]).join('') + '重启后生效并复核'
  const swapped = (text: string, at: number): string => `${text.slice(0, at)}另${text.slice(at + 1)}`
  for (let i = 0; i < 12; i++) {
    const line = longLine(i)
    texts.push(line)
    texts.push(swapped(line, 5 + i))
  }

  const rows = texts.map((text, index) => ({
    id: `d${String(index).padStart(3, '0')}`,
    kind: 'fact',
    subject: `k${index % 5}`,
    text,
    updatedAt: Date.now() - index * 1000,
  }))
  await seed(db, rows)

  // 参照实现：老逻辑，逐个比对，不看前缀。
  const byText = new Map(rows.map((row) => [row.id, row]))
  const clusters: string[][] = []
  for (const row of rows) {
    const mine = tokens(row.text)
    const norm = normalizeText(row.text)
    const hit = clusters.find((cluster) =>
      cluster.some((member) => {
        const other = byText.get(member) as (typeof rows)[number]
        if (normalizeText(other.text) === norm) return true
        return jaccard(tokens(other.text), mine) >= GATE
      }),
    )
    if (hit) hit.push(row.id)
    else clusters.push([row.id])
  }

  const report = new Consolidator({ db, journal, similarityGate: GATE }).run({ workspaceId: WS, agentId: AGENT })

  const statuses = db.all<{ entity_id: string; status: string }>(`SELECT entity_id, status FROM memory_entity`)
  const status = new Map(statuses.map((row) => [row.entity_id, row.status]))

  assert.equal(report.deduped + report.merged, rows.length - clusters.length, '合并总数要与参照实现一致')
  assert.ok(
    clusters.some(
      (cluster) =>
        cluster.length > 1 &&
        new Set(cluster.map((id) => normalizeText(byText.get(id)?.text ?? ''))).size > 1,
    ),
    '数据没覆盖到「正文不同但相似」的分支，差分测试就失去意义了',
  )
  for (const cluster of clusters) {
    const active = cluster.filter((id) => status.get(id) === 'active')
    const merged = cluster.filter((id) => status.get(id) === 'merged')
    if (cluster.length === 1) {
      assert.equal(active.length, 1, `单条簇 ${cluster[0]} 不该被并进别的簇`)
      continue
    }
    assert.equal(active.length, 1, `簇 ${JSON.stringify(cluster)} 应恰好留一条活跃`)
    assert.equal(merged.length, cluster.length - 1, `簇 ${JSON.stringify(cluster)} 其余都该标 merged`)
  }
})
