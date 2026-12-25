/**
 * dsh-shared-memories — 记忆总览：正文编辑弹层（client/memory/edit-text-dialog.tsx）
 * ---------------------------------------------------------------------------
 * 修改记忆正文会写入新版本，旧版本进时间树，不直接覆盖。
 */

import { useState, type ReactNode } from 'react'
import type { MemoryCard } from '../../shared/console-api.js'
import { api } from '../api.js'
import { Modal, Tag } from '../ui.js'

/* ── 记忆正文编辑弹层 ─────────────────────────────────────────────────── */

export function EditTextDialog(props: {
  memory: MemoryCard
  onClose: () => void
  onSaved: () => Promise<void>
}): ReactNode {
  const [text, setText] = useState<string>(props.memory.text)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const save = async (): Promise<void> => {
    const next = text.trim()
    if (next === '') {
      setError('正文不能为空')
      return
    }
    setBusy(true)
    setError(null)
    try {
      await api.editMemory({ entityId: props.memory.entityId, agentId: props.memory.agentId, text: next })
      await props.onSaved()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '修改失败')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      title='修改记忆正文'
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
        <div className='dsm-field'>
          <span className='dsm-field-label'>新正文</span>
          <textarea
            className='dsm-input'
            rows={5}
            style={{ minHeight: 96, resize: 'vertical' }}
            value={text}
            onChange={(event) => setText(event.target.value)}
            placeholder='写下这条记忆的新表述…'
          />
        </div>

        {error === null ? null : <Tag tone='danger'>{error}</Tag>}

        <p className='dsm-caption'>
          修改会写入一条新的记忆版本，旧版本进时间树，不会被直接覆盖。
        </p>
      </div>
    </Modal>
  )
}
