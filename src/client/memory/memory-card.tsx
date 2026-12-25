/**
 * dsh-shared-memories — 记忆总览：单条记忆卡片（client/memory/memory-card.tsx）
 * ---------------------------------------------------------------------------
 * 顶部状态/类型/信任度，中部正文，底部情感、来源、版本与操作。
 */

import type { ReactNode } from 'react'
import type { MemoryCard } from '../../shared/console-api.js'
import { topicLabel } from '../../shared/topics.js'
import { distillLabel, emotionLabel, kindLabel, statusLabel } from '../i18n.js'
import { formatDateTime, shortId, trustLevel } from '../format.js'
import { EmotionChip, StatusDot, Tag, TrustBar } from '../ui.js'
import { STATUS_DOT, STATUS_TONE } from './palette.js'

/* ── 单条记忆卡片 ─────────────────────────────────────────────────────── */

export function MemoryCardView(props: {
  memory: MemoryCard
  agentName: string
  onEditEmotion: () => void
  onEditText: () => void
  onDelete: () => void
}): ReactNode {
  const { memory } = props
  const trust = trustLevel(memory.trust)
  const emotion = memory.emotion

  return (
    <article className='dsm-card'>
      {/* 顶部：状态 + 类型 + 信任度 */}
      <div className='dsm-card-head'>
        <StatusDot tone={STATUS_DOT[memory.status]} />
        <Tag tone={STATUS_TONE[memory.status]}>{statusLabel(memory.status)}</Tag>
        <Tag tone='outline'>{kindLabel(memory.kind)}</Tag>
        {memory.topics.map((topic) => (
          <Tag key={topic} tone='idle' title='按正文自动归类'>
            {topicLabel(topic)}
          </Tag>
        ))}
        {memory.distillStatus === 'raw' ? null : (
          <Tag
            tone={memory.distillStatus === 'failed' ? 'warn' : 'idle'}
            title={memory.distillStatus === 'failed' ? '提炼失败：这条记忆没有被归并' : '已从原始对话提炼成长期记忆'}
          >
            {distillLabel(memory.distillStatus)}
          </Tag>
        )}
        <span className='dsm-spacer' />
        <TrustBar value={memory.trust} tone={trust.tone} label={`信任度 ${trust.label}`} />
      </div>

      {/* 中部：正文 */}
      <div className='dsm-card-body'>{memory.text}</div>

      {/* 底部：情感 + 来源 */}
      <div className='dsm-card-foot'>
        {emotion === null ? (
          <EmotionChip
            label='neutral'
            placeholder
            onClick={props.onEditEmotion}
            title='点击标注情感'
          />
        ) : (
          <EmotionChip
            label={emotion.label}
            text={emotionLabel(emotion.label)}
            intensity={emotion.intensity}
            onClick={props.onEditEmotion}
            title={`${emotionLabel(emotion.label)}｜对象：${emotion.subject}｜触发：${emotion.trigger}`}
          />
        )}
        <span className='dsm-muted'>来源 {props.agentName}</span>
        <span className='dsm-mono' title={`主题（去重键）：${memory.subjectKey}`}>
          主题：{memory.subjectKey}
        </span>
        <span className='dsm-spacer' />
        <span className='dsm-caption' title={`版本 ${memory.versionId}`}>
          {formatDateTime(memory.validFrom)} · {shortId(memory.versionId)}
        </span>
        <button
          type='button'
          className='dsm-btn dsm-btn--sm dsm-btn--ghost'
          onClick={props.onEditText}
          title='修改这条记忆的正文（旧版本会进时间树，不直接覆盖）'
        >
          编辑
        </button>
        <button
          type='button'
          className='dsm-btn dsm-btn--sm dsm-btn--danger'
          onClick={props.onDelete}
          title='删除这条记忆（软删，时间树里仍可回看）'
        >
          删除
        </button>
      </div>
    </article>
  )
}
