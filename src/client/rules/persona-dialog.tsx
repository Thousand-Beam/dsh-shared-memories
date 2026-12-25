/**
 * dsh-shared-memories — 规则与人格：落锁确认弹层（client/rules/persona-dialog.tsx）
 * ---------------------------------------------------------------------------
 * 落锁是不可逆确认：要把 Agent 名字原样敲一遍才允许写入基线。
 */

import { useState, type ReactNode } from 'react'
import type { PersonaDoc } from '../../shared/console-api.js'
import { agentLabel, shortCode } from '../format.js'
import { Modal, Tag } from '../ui.js'

/* ── 落锁确认 ─────────────────────────────────────────────────────────── */

export function ConfirmPersonaDialog(props: {
  persona: PersonaDoc
  busy: boolean
  onClose: () => void
  onConfirm: () => void
}): ReactNode {
  const [typed, setTyped] = useState('')
  /** 让人敲的是**名字**，不是 36 位 uuid —— 名字为空时才退回代号。 */
  const expected = agentLabel(props.persona).trim()
  const ok = typed.trim() === expected

  return (
    <Modal
      title='确认写入并落锁'
      onClose={props.onClose}
      actions={
        <>
          <button type='button' className='dsm-btn dsm-btn--ghost' onClick={props.onClose} disabled={props.busy}>
            取消
          </button>
          <button type='button' className='dsm-btn dsm-btn--primary' onClick={props.onConfirm} disabled={!ok || props.busy}>
            {props.busy ? '写入中…' : '确认写入'}
          </button>
        </>
      }
    >
      <div className='dsm-stack' style={{ gap: 10 }}>
        <p>
          写入后这份人格会成为该 Agent 的<strong>基线</strong>，之后的漂移会被判定为越线。
          为了确认你动的是哪个 Agent，请把它的名字原样敲一遍：
        </p>
        <div className='dsm-quote' title={props.persona.agentId}>
          {expected}
          <span className='dsm-caption dsm-mono' style={{ marginLeft: 8 }}>
            #{shortCode(props.persona.agentId)}
          </span>
        </div>
        <input
          className='dsm-input'
          value={typed}
          placeholder='在此输入 Agent 名字'
          onChange={(event) => setTyped(event.target.value)}
        />
        {typed !== '' && !ok ? <Tag tone='danger'>名字不完全一致</Tag> : null}
      </div>
    </Modal>
  )
}
