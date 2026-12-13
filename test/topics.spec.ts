/**
 * 主题标签（shared/topics.ts）的回归用例。
 *
 * 这里刻意断言"命中了哪个主题"，而不是"一共几个"：词表是为真实记忆语料写的，
 * 一旦有人加了个太宽的词，最典型的几条会把主题抢走，这一组会立刻红。
 */

import assert from 'node:assert/strict'
import test from 'node:test'

import { TOPIC_RULES, topicLabel, topicsOf } from '../src/shared/topics.js'

test('主题：英文关键词不区分大小写，且不重复计数超过 3 次', () => {
  const hit = topicsOf('用 npm pack 打了 TGZ，tgz 里少了 scripts，tgz 又打了一次')
  assert.ok(hit.includes('release'), `期望 release，实际 ${JSON.stringify(hit)}`)
  assert.ok(!hit.includes('memory'))
})

test('主题：中文长词优先于短词，避免"库"这种词污染', () => {
  const hit = topicsOf('记忆库里 8000 条，召回只取最近 400 条')
  assert.equal(hit[0], 'memory')
  assert.ok(!hit.includes('dsh'))
})

test('主题：subjectKey 命中的主题加权，排在正文偶然提及之前', () => {
  const text = '顺手跑了一下测试，然后改了 git 分支'
  const plain = topicsOf(text)
  const weighted = topicsOf(text, 'snapshot/sync')
  assert.ok(plain.includes('git') || plain.includes('test'))
  assert.equal(weighted[0], 'snapshot', `期望 snapshot 排第一，实际 ${JSON.stringify(weighted)}`)
})

test('主题：空文本返回空数组；最多三个标签', () => {
  assert.deepEqual(topicsOf(''), [])
  assert.deepEqual(topicsOf('   ', ''), [])
  const many = topicsOf('dsh 插件 记忆 快照 发版 市场 测试 编译 git windows prts 代理 token 文档 界面')
  assert.ok(many.length <= 3)
})

test('主题：每个 id 都有中文名，且 id 不重复', () => {
  const ids = TOPIC_RULES.map((rule) => rule.id)
  assert.equal(new Set(ids).size, ids.length)
  for (const id of ids) assert.notEqual(topicLabel(id), id, `主题 ${id} 缺中文名`)
  assert.equal(topicLabel('no-such-topic'), 'no-such-topic')
})

test('主题：英文按整词匹配，不因子串误挂', () => {
  // 这条正文里只有 "async" 与 "digit"，没有任何同步或 git 操作。
  const hit = topicsOf('This async helper only counts digits, nothing else')
  assert.ok(!hit.includes('snapshot'), `async 不该命中 sync：${JSON.stringify(hit)}`)
  assert.ok(!hit.includes('git'), `digit 不该命中 git：${JSON.stringify(hit)}`)

  // 真整词仍然要命中。
  const real = topicsOf('run git commit, then sync the branch')
  assert.ok(real.includes('git'), `真 git 必须命中：${JSON.stringify(real)}`)
  assert.ok(real.includes('snapshot'), `真 sync 必须命中：${JSON.stringify(real)}`)
})

test('主题：max=0 表示不要标签', () => {
  assert.deepEqual(topicsOf('记忆 快照 插件', '', 0), [])
  assert.equal(topicsOf('记忆 快照 插件', '', 1).length, 1)
})
