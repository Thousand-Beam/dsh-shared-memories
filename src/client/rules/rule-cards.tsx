/**
 * dsh-shared-memories — 规则与人格：经验条目与升格请求（client/rules/rule-cards.tsx）
 * ---------------------------------------------------------------------------
 * 四阶经验卡（现象 → 经验 → 模式 → 规则）、字段行与带倒计时的待确认升格卡。
 */

import { useEffect, useState, type ReactNode } from 'react'
import type { PromotionPreview, RuleItem, RuleStage } from '../../shared/console-api.js'
import { stageLabel } from '../i18n.js'
import { formatDateTime, shortCode } from '../format.js'
import { Tag } from '../ui.js'

export const STAGES: ReadonlyArray<RuleStage> = ['observation', 'lesson', 'pattern', 'rule']

const STAGE_TONE: Record<RuleStage, 'idle' | 'accent' | 'ok' | 'warn'> = {
  observation: 'idle',
  lesson: 'accent',
  pattern: 'ok',
  rule: 'warn',
}

export function nextStage(stage: RuleStage): RuleStage | null {
  const index = STAGES.indexOf(stage)
  const next = index < 0 ? undefined : STAGES[index + 1]
  return next ?? null
}

function previousStage(stage: RuleStage): RuleStage {
  const index = STAGES.indexOf(stage)
  const previous = index <= 0 ? undefined : STAGES[index - 1]
  return previous ?? 'observation'
}

/* ── 单条经验 ─────────────────────────────────────────────────────────── */

export function RuleCard(props: { item: RuleItem; onPromote: () => void; onDelete: () => void }): ReactNode {
  const { item } = props
  const to = nextStage(item.stage)
  return (
    <article className='dsm-card'>
      <div className='dsm-card-head'>
        <Tag tone={STAGE_TONE[item.stage]}>{stageLabel(item.stage)}</Tag>
        {item.confirmed ? <Tag tone='ok'>已确认</Tag> : null}
        <Tag tone='idle'>出现 {item.occurrences} 次</Tag>
        <span className='dsm-spacer' />
        <span className='dsm-caption'>{formatDateTime(item.updatedAt)}</span>
      </div>

      <div className='dsm-card-body'>{item.observation}</div>

      <div className='dsm-stack' style={{ gap: 6, marginTop: 10 }}>
        {item.lesson === '' ? null : <FieldLine label='经验' text={item.lesson} />}
        {item.pattern === '' ? null : <FieldLine label='模式' text={item.pattern} />}
        {item.rule === '' ? null : <FieldLine label='规则' text={item.rule} />}
      </div>

      <div className='dsm-card-foot'>
        <span className='dsm-caption dsm-mono' title={`踩坑记录 ${item.pitfallId}`}>
          #{shortCode(item.pitfallId)}
        </span>
        <span className='dsm-spacer' />
        {to === null ? (
          <span className='dsm-caption'>已经是最高阶</span>
        ) : (
          <button
            type='button'
            className='dsm-btn dsm-btn--sm'
            onClick={props.onPromote}
            title='把这条踩坑升级到更高阶：先生成一个待确认的升格请求'
          >
            升格为「{stageLabel(to)}」
          </button>
        )}
        <button
          type='button'
          className='dsm-btn dsm-btn--sm dsm-btn--danger'
          onClick={props.onDelete}
          title='删除这条踩坑记录（不可恢复）'
        >
          删除
        </button>
      </div>
    </article>
  )
}

function FieldLine(props: { label: string; text: string }): ReactNode {
  return (
    <div className='dsm-row' style={{ alignItems: 'flex-start', gap: 8 }}>
      <span className='dsm-tag dsm-tag--outline' style={{ flex: '0 0 auto' }}>
        {props.label}
      </span>
      <span style={{ fontSize: 12.5, lineHeight: 1.7 }}>{props.text}</span>
    </div>
  )
}

/* ── 待确认升格卡 ─────────────────────────────────────────────────────── */

export function PendingCard(props: {
  request: PromotionPreview
  onConfirm: () => void
  onReject: () => void
}): ReactNode {
  const { request } = props
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [])
  const left = Math.max(0, Math.round((request.expiresAt - now) / 1000))

  return (
    <article className='dsm-card dsm-card--accent'>
      <div className='dsm-card-head'>
        <Tag tone='warn'>待确认</Tag>
        <span className='dsm-h3'>
          {stageLabel(previousStage(request.to))} → {stageLabel(request.to)}
        </span>
        <span className='dsm-spacer' />
        <span className='dsm-caption dsm-num'>{left}s 后失效</span>
      </div>
      <div className='dsm-stack' style={{ gap: 6, marginTop: 10 }}>
        <FieldLine label='现象' text={request.preview.observation} />
        {request.preview.lesson === '' ? null : <FieldLine label='经验' text={request.preview.lesson} />}
        {request.preview.pattern === '' ? null : <FieldLine label='模式' text={request.preview.pattern} />}
        {request.preview.rule === '' ? null : <FieldLine label='规则' text={request.preview.rule} />}
      </div>
      <div className='dsm-card-foot'>
        <span className='dsm-spacer' />
        <button type='button' className='dsm-btn dsm-btn--sm dsm-btn--ghost' onClick={props.onReject}>
          放弃
        </button>
        <button type='button' className='dsm-btn dsm-btn--sm dsm-btn--primary' onClick={props.onConfirm}>
          确认写入
        </button>
      </div>
    </article>
  )
}
