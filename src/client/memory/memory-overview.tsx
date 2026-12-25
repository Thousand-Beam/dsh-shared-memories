/**
 * dsh-shared-memories — 记忆总览：分布概览卡（client/memory/memory-overview.tsx）
 * ---------------------------------------------------------------------------
 * 四条数字 + 类型分布 + 主题分布 + 近七天写入；全部由已载入的记忆现算。
 */

import { useMemo, useState, type ReactNode } from 'react'
import type { MemoryCard } from '../../shared/console-api.js'
import { topicLabel } from '../../shared/topics.js'
import type { ConsoleState } from '../state.js'
import { kindLabel } from '../i18n.js'
import { Pill, Stat } from '../ui.js'

const DAY = 24 * 60 * 60 * 1000

/**
 * 概览卡片：四条数字 + 类型分布 + 主题分布 + 近七天写入。
 * 全部由已载入的记忆现算，不发额外请求；数字点击即筛选。
 */
export function MemoryOverview(props: {
  state: ConsoleState
  /** 已过滤的集合：概览必须和下面的列表说同一件事（否则"类型分布 914"、
   *  列表只有 12 条，用户第一反应是这页坏了）。 */
  visible: readonly MemoryCard[]
  onPickKind: (kind: string) => void
  onPickTopic: (topic: string) => void
}): ReactNode {
  const { state, visible } = props
  // 固定一次"现在"：写进 useMemo 依赖里每次都变，缓存等于没有；跨零点也不会自己刷，
  // 但这是纯展示的"近 7 天"，下次进面板自然重算。
  const [now] = useState(() => Date.now())
  const active = visible.filter((card) => card.status === 'active')
  // 与下面的"近 7 天写入"同口径：都算窗口内写入的全部状态，否则同一张卡两个数对不上。
  const fresh = visible.filter((card) => now - card.validFrom <= 7 * DAY).length
  const sleeping = active.filter((card) => card.lastRecalledAt === 0).length
  const forgotten = visible.filter((card) => card.status === 'forgotten').length

  const kindCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const card of visible) counts.set(card.kind, (counts.get(card.kind) ?? 0) + 1)
    return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6)
  }, [visible])

  const topicCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const card of visible) {
      for (const topic of card.topics) counts.set(topic, (counts.get(topic) ?? 0) + 1)
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8)
  }, [visible])

  const days = useMemo(() => {
    const buckets = Array.from({ length: 7 }, (_, index) => {
      const start = new Date(now - (6 - index) * DAY)
      start.setHours(0, 0, 0, 0)
      return { label: `${start.getMonth() + 1}/${start.getDate()}`, count: 0, from: start.getTime() }
    })
    for (const card of visible) {
      for (let index = buckets.length - 1; index >= 0; index -= 1) {
        const bucket = buckets[index]
        if (bucket && card.validFrom >= bucket.from) {
          bucket.count += 1
          break
        }
      }
    }
    return buckets
  }, [visible, now])

  const maxKind = Math.max(1, ...kindCounts.map(([, n]) => n))
  const maxDay = Math.max(1, ...days.map((day) => day.count))

  return (
    <div className='dsm-card dsm-card--flat dsm-overview'>
      <div className='dsm-overview-stats'>
        <Stat value={<span className='dsm-num'>{active.length}</span>} label='活跃' />
        <Stat value={<span className='dsm-num'>{fresh}</span>} label='近 7 天新增' />
        <Stat value={<span className='dsm-num'>{sleeping}</span>} label='还没被用到' />
        <Stat value={<span className='dsm-num'>{forgotten}</span>} label='已遗忘' />
      </div>

      <div className='dsm-overview-grid'>
        <div className='dsm-overview-col'>
          <span className='dsm-filter-label'>类型分布（点一下筛选）</span>
          {kindCounts.length === 0 ? <span className='dsm-caption'>还没有记忆</span> : null}
          {kindCounts.map(([kind, count]) => (
            <button
              key={kind}
              type='button'
              className={
                state.filters.kinds.includes(kind) ? 'dsm-bar-row dsm-bar-row--active' : 'dsm-bar-row'
              }
              aria-pressed={state.filters.kinds.includes(kind)}
              onClick={() => props.onPickKind(kind)}
            >
              <span className='dsm-bar-label'>{kindLabel(kind)}</span>
              <span className='dsm-bar-track'>
                <span className='dsm-bar-fill' style={{ width: `${Math.round((count / maxKind) * 100)}%` }} />
              </span>
              <span className='dsm-bar-value'>{count}</span>
            </button>
          ))}
        </div>

        <div className='dsm-overview-col'>
          <span className='dsm-filter-label'>主题分布（按正文自动归类，点一下筛选）</span>
          <div className='dsm-pill-row'>
            {topicCounts.length === 0 ? <span className='dsm-caption'>暂无主题</span> : null}
            {topicCounts.map(([topic, count]) => (
              <Pill
                key={topic}
                label={`${topicLabel(topic)} · ${count}`}
                active={state.filters.topics.includes(topic)}
                onClick={() => props.onPickTopic(topic)}
              />
            ))}
          </div>
          <span className='dsm-filter-label' style={{ marginTop: 10 }}>近 7 天写入</span>
          <div className='dsm-spark'>
            {days.map((day) => (
              <span key={day.label} className='dsm-spark-col' title={`${day.label} · ${day.count} 条`}>
                <span className='dsm-spark-bar' style={{ height: `${Math.max(2, Math.round((day.count / maxDay) * 42))}px` }} />
                <span className='dsm-spark-label'>{day.label}</span>
              </span>
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}
