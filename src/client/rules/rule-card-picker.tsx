/**
 * dsh-shared-memories — 规则与人格：记忆规则卡片选择弹层（client/rules/rule-card-picker.tsx）
 * ---------------------------------------------------------------------------
 * 抽卡弹层：手写一句规则，或从当前人格最近的记忆里挑一条；状态由 RulesView 持有。
 */

import type { ReactNode } from 'react'
import type { MemoryCard } from '../../shared/console-api.js'
import { RULE_CARD_MAX_CHARS, RULE_CARD_SLOTS } from '../../shared/persona-tone.js'
import { Modal } from '../ui.js'

export function RuleCardPicker(props: {
  slot: number
  draft: string
  saving: boolean
  memories: MemoryCard[] | null
  query: string
  onDraftChange: (value: string) => void
  onQueryChange: (value: string) => void
  onClose: () => void
  onApply: (raw: string) => void
}): ReactNode {
  return (
        <Modal
          title={`插入记忆规则卡片 · 卡片 ${props.slot === 0 ? '①' : '②'}`}
          onClose={props.saving ? undefined : props.onClose}
          actions={
            <>
              <button type='button' className='dsm-btn' onClick={props.onClose} disabled={props.saving}>
                取消
              </button>
              <button
                type='button'
                className='dsm-btn dsm-btn--primary'
                disabled={props.saving || props.draft.trim() === ''}
                onClick={() => {
                  void props.onApply(props.draft)
                }}
              >
                {props.saving ? '写入中…' : '插入这张卡片'}
              </button>
            </>
          }
        >
          <div className='dsm-stack' style={{ gap: 10 }}>
            <span className='dsm-caption'>
              卡片会写进这个人格的底层系统提示，在所有对话里生效，优先级高于一般记忆。最多 {RULE_CARD_SLOTS} 张，每张 {RULE_CARD_MAX_CHARS} 字以内。
            </span>
            <textarea
              className='dsm-input dsm-textarea'
              rows={5}
              maxLength={RULE_CARD_MAX_CHARS}
              value={props.draft}
              placeholder='例如：每次回答先给结论，再给理由；不确定就直接说不确定，不要含糊其辞。'
              aria-label='记忆规则卡片内容'
              onChange={(event) => props.onDraftChange(event.target.value)}
            />
            <span className='dsm-caption' style={{ textAlign: 'right' }}>
              {props.draft.trim().length} / {RULE_CARD_MAX_CHARS}
            </span>
            <div className='dsm-divider' />
            <div className='dsm-row' style={{ gap: 8 }}>
              <span className='dsm-h3'>或从已有记忆里挑一条</span>
              <span className='dsm-spacer' />
              <input
                className='dsm-input dsm-input--sm'
                style={{ maxWidth: 180 }}
                placeholder='筛一下…'
                value={props.query}
                aria-label='筛选已有记忆'
                onChange={(event) => props.onQueryChange(event.target.value)}
              />
            </div>
            {props.memories === null ? (
              <span className='dsm-caption'>正在读取记忆…</span>
            ) : props.memories.length === 0 ? (
              <span className='dsm-caption'>还没有可用记忆。先手写一条也可以。</span>
            ) : (
              <div className='dsm-card-pick-list'>
                {props.memories
                  .filter((memory) => props.query.trim() === '' || memory.text.includes(props.query.trim()))
                  .map((memory) => (
                    <button
                      key={memory.versionId}
                      type='button'
                      className='dsm-card-pick-item'
                      disabled={props.saving}
                      title={memory.text}
                      onClick={() => {
                        void props.onApply(memory.text)
                      }}
                    >
                      <span className='dsm-card-pick-kind'>{memory.kind}</span>
                      {memory.text.length > 220 ? `${memory.text.slice(0, 220)}…` : memory.text}
                    </button>
                  ))}
              </div>
            )}
          </div>
        </Modal>
  )
}
