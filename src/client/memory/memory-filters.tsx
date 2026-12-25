/**
 * dsh-shared-memories — 记忆总览：胶囊筛选区（client/memory/memory-filters.tsx）
 * ---------------------------------------------------------------------------
 * 记忆类型 / 情感色彩 / 主题 / 状态四组胶囊与结果计数；筛选状态仍由 store 持有。
 */

import type { ReactNode } from 'react'
import { topicLabel } from '../../shared/topics.js'
import type { MemoryFilters as MemoryFilterState } from '../state.js'
import { emotionLabel, kindLabel, statusLabel } from '../i18n.js'
import { Pill } from '../ui.js'
import { EMOTION_DOT, STATUS_DOT } from './palette.js'

export function MemoryFilters(props: {
  filters: MemoryFilterState
  kindOptions: readonly string[]
  emotionOptions: readonly string[]
  topicOptions: readonly string[]
  filtering: boolean
  visibleCount: number
  total: number
  onToggle: (key: 'kinds' | 'emotions' | 'topics' | 'statuses', value: string) => void
  onClearFilters: () => void
}): ReactNode {
  const { filters, filtering, visibleCount, total } = props

  return (
      <div className='dsm-card dsm-card--flat dsm-stack' style={{ gap: 12 }}>
        <div className='dsm-filter-block'>
          <span className='dsm-filter-label'>记忆类型</span>
          <div className='dsm-pill-row'>
            {props.kindOptions.map((kind) => (
              <Pill
                key={kind}
                label={kindLabel(kind)}
                active={filters.kinds.includes(kind)}
                onClick={() => props.onToggle('kinds', kind)}
              />
            ))}
          </div>
        </div>
        <div className='dsm-filter-block'>
          <span className='dsm-filter-label'>情感色彩</span>
          <div className='dsm-pill-row'>
            {props.emotionOptions.map((emotion) => (
              <Pill
                key={emotion}
                label={emotionLabel(emotion)}
                dot={EMOTION_DOT[emotion] ?? 'var(--dsm-neutral)'}
                active={filters.emotions.includes(emotion)}
                onClick={() => props.onToggle('emotions', emotion)}
              />
            ))}
          </div>
        </div>
        {props.topicOptions.length === 0 && filters.topics.length === 0 ? null : (
          <div className='dsm-filter-block'>
            <span className='dsm-filter-label'>主题（按正文自动归类）</span>
            <div className='dsm-pill-row'>
              {[...new Set([...props.topicOptions, ...filters.topics])].map((topic) => (
                <Pill
                  key={topic}
                  label={topicLabel(topic)}
                  active={filters.topics.includes(topic)}
                  onClick={() => props.onToggle('topics', topic)}
                />
              ))}
            </div>
          </div>
        )}
        <div className='dsm-filter-block'>
          <span className='dsm-filter-label'>状态</span>
          <div className='dsm-pill-row'>
            {(['active', 'merged', 'forgotten', 'quarantined'] as const).map((status) => (
              <Pill
                key={status}
                label={statusLabel(status)}
                dot={STATUS_DOT[status] === 'ok' ? 'var(--dsm-ok)' : STATUS_DOT[status] === 'danger' ? 'var(--dsm-danger)' : 'var(--dsm-neutral)'}
                active={filters.statuses.includes(status)}
                onClick={() => props.onToggle('statuses', status)}
              />
            ))}
          </div>
        </div>
        {filtering ? (
          <div className='dsm-row dsm-row--wrap' style={{ gap: 8 }}>
            <span className='dsm-caption'>正在按 {visibleCount} / {total} 条展示</span>
            <span className='dsm-spacer' />
            <button
              type='button'
              className='dsm-btn dsm-btn--sm dsm-btn--ghost'
              onClick={props.onClearFilters}
            >
              清除筛选
            </button>
          </div>
        ) : null}
      </div>
  )
}
