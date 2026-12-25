/**
 * dsh-shared-memories — 记忆总览：情感修正弹层（client/memory/emotion-dialog.tsx）
 * ---------------------------------------------------------------------------
 * 修正情感标签 / 对象 / 触发事件 / 强度，写入新版本，旧版本进时间树。
 */

import { useState, type ReactNode } from 'react'
import type { MemoryCard } from '../../shared/console-api.js'
import { api } from '../api.js'
import { EMOTION_ORDER, emotionLabel } from '../i18n.js'
import { Modal, Pill, Tag } from '../ui.js'
import { EMOTION_DOT } from './palette.js'

/* ── 情感修正弹层 ─────────────────────────────────────────────────────── */

const INTENSITY_STEPS = [0.2, 0.4, 0.6, 0.8, 1] as const

export function EmotionDialog(props: {
  memory: MemoryCard
  onClose: () => void
  onSaved: () => Promise<void>
}): ReactNode {
  const emotion = props.memory.emotion
  const [label, setLabel] = useState<string>(emotion?.label ?? 'neutral')
  const [subject, setSubject] = useState<string>(emotion?.subject ?? '')
  const [trigger, setTrigger] = useState<string>(emotion?.trigger ?? '')
  const [intensity, setIntensity] = useState<number>(emotion?.intensity ?? 0.6)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const save = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      await api.fixEmotion({
        versionId: props.memory.versionId,
        agentId: props.memory.agentId,
        label,
        subject: subject.trim() === '' ? undefined : subject.trim(),
        trigger: trigger.trim() === '' ? undefined : trigger.trim(),
        intensity,
      })
      await props.onSaved()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '修正失败')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      title='修正情感归因'
      onClose={props.onClose}
      actions={
        <>
          <button type='button' className='dsm-btn dsm-btn--ghost' onClick={props.onClose} disabled={busy}>
            取消
          </button>
          <button
            type='button'
            className='dsm-btn dsm-btn--primary'
            onClick={() => {
              void save()
            }}
            disabled={busy}
          >
            {busy ? '保存中…' : '保存'}
          </button>
        </>
      }
    >
      <div className='dsm-stack' style={{ gap: 12 }}>
        <div className='dsm-quote'>{props.memory.text}</div>

        <div className='dsm-filter-block'>
          <span className='dsm-field-label'>情感标签</span>
          <div className='dsm-pill-row'>
            {EMOTION_ORDER.map((option) => (
              <Pill
                key={option}
                label={emotionLabel(option)}
                dot={EMOTION_DOT[option] ?? 'var(--dsm-neutral)'}
                active={label === option}
                onClick={() => setLabel(option)}
              />
            ))}
          </div>
        </div>

        <div className='dsm-form-grid'>
          <label className='dsm-field'>
            <span className='dsm-field-label'>情感对象（谁/什么引起的）</span>
            <input className='dsm-input dsm-input--sm' value={subject} onChange={(event) => setSubject(event.target.value)} placeholder='例如：用户、某个报错' />
          </label>
          <label className='dsm-field'>
            <span className='dsm-field-label'>触发事件</span>
            <input className='dsm-input dsm-input--sm' value={trigger} onChange={(event) => setTrigger(event.target.value)} placeholder='例如：构建失败' />
          </label>
        </div>

        <div className='dsm-field'>
          <span className='dsm-field-label'>强度 {Math.round(intensity * 100)}%</span>
          <div className='dsm-pill-row'>
            {INTENSITY_STEPS.map((step) => (
              <Pill key={step} label={`${Math.round(step * 100)}%`} active={Math.abs(intensity - step) < 0.05} onClick={() => setIntensity(step)} />
            ))}
          </div>
          <input
            className='dsm-range'
            type='range'
            min={0}
            max={1}
            step={0.05}
            value={intensity}
            onChange={(event) => setIntensity(Number(event.target.value))}
          />
        </div>

        {error === null ? null : <Tag tone='danger'>{error}</Tag>}

        <p className='dsm-caption'>
          修正会写入一条新的记忆版本，旧版本进时间树，不会被直接覆盖。
        </p>
      </div>
    </Modal>
  )
}
