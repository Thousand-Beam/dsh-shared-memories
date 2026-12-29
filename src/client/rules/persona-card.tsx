/**
 * dsh-shared-memories — 规则与人格：人格档案卡（client/rules/persona-card.tsx）
 * ---------------------------------------------------------------------------
 * 左侧编辑人格（名字 / 性格倾向 traits），右侧实时预览将注入模型的提示词
 * 与最多两张记忆规则卡片。状态仍由 RulesView 持有，这里只负责呈现与事件上抛。
 */

import type { Dispatch, ReactNode, SetStateAction } from 'react'
import type { PersonaDoc } from '../../shared/console-api.js'
import { RULE_CARD_SLOTS } from '../../shared/persona-tone.js'
import { traitLabel } from '../i18n.js'
import { formatRelative } from '../format.js'
import { Tag } from '../ui.js'
import { PersonaPrompt, renderPersonaMarkdown } from './prompt-preview.js'

export function PersonaCard(props: {
  persona: PersonaDoc
  editingKey: string | null
  saving: boolean
  cardSaving: boolean
  setPersona: Dispatch<SetStateAction<PersonaDoc | null>>
  setEditingKey: Dispatch<SetStateAction<string | null>>
  onSave: () => void
  onLockOpen: () => void
  onOpenCardPicker: (slot: number) => void
  onRemoveCard: (slot: number) => void
}): ReactNode {
  const { persona, editingKey, saving, cardSaving, setPersona, setEditingKey } = props

  return (
      <div className='dsm-card'>
        <div className='dsm-card-head'>
          <span className='dsm-h2'>人格档案</span>
          <Tag tone='outline' title={`基线指纹：${persona.baselineHash}`}>
            底线已落锁 · {persona.baselineHash.slice(0, 12)}
          </Tag>
          <span className='dsm-spacer' />
          <span className='dsm-caption'>更新于 {formatRelative(persona.updatedAt)}</span>
        </div>
        <span className='dsm-caption'>这里管人格与底线，也管把踩坑逐级升格成硬规则</span>

        <div className='dsm-split dsm-split--inject' style={{ marginTop: 14 }}>
          {/* 左：编辑 */}
          <div className='dsm-stack' style={{ gap: 12 }}>
            <div className='dsm-form-grid'>
              <label className='dsm-field'>
                <span className='dsm-field-label'>名字</span>
                <input
                  className='dsm-input dsm-input--sm'
                  value={persona.name}
                  onChange={(event) => setPersona({ ...persona, name: event.target.value })}
                />
              </label>
              {/* 「成长刻度」（内部字段 age）已从界面隐去：
 它只存库、只随快照保存，不参与提示渲染。人格由下面的特质驱动，
                  界面上再放一个数字，只会诱导用户去调它、也诱导模型去念它。 */}
            </div>

            <div className='dsm-filter-block'>
              <span className='dsm-filter-label'>性格倾向</span>
              <div className='dsm-stack' style={{ gap: 8 }}>
                {Object.entries(persona.traits).map(([key, value]) => (
                  <div className='dsm-row' key={key} style={{ gap: 8 }}>
                    {editingKey === key ? (
                      <input
                        className='dsm-input dsm-input--sm'
                        style={{ width: 108 }}
                        autoFocus
                        value={key}
                        onChange={(event) => {
                          const renamed = event.target.value
                          setEditingKey(renamed)
                          setPersona((current) => {
                            if (current === null) return current
                            const next: Record<string, number> = {}
                            for (const [traitKey, traitValue] of Object.entries(current.traits)) {
                              next[traitKey === key ? renamed : traitKey] = traitValue
                            }
                            return { ...current, traits: next }
                          })
                        }}
                        onBlur={() => setEditingKey(null)}
                      />
                    ) : (
                      <button
                        type='button'
                        className='dsm-tag dsm-tag--outline'
                        style={{ width: 108, justifyContent: 'space-between' }}
                        title={`改键名（当前：${key}）`}
                        onClick={() => setEditingKey(key)}
                      >
                        <span className='dsm-truncate'>{traitLabel(key)}</span>
                        <span aria-hidden='true' style={{ opacity: 0.45 }}>✎</span>
                      </button>
                    )}
                    <input
                      className='dsm-range'
                      style={{ flex: '1 1 auto' }}
                      type='range'
                      min={0}
                      max={1}
                      step={0.05}
                      value={value}
                      onChange={(event) => {
                        const nextValue = Number(event.target.value)
                        setPersona((current) =>
                          current === null ? current : { ...current, traits: { ...current.traits, [key]: nextValue } },
                        )
                      }}
                    />
                    <span className='dsm-caption dsm-num' style={{ width: 34, textAlign: 'right' }}>
                      {value.toFixed(2)}
                    </span>
                    <button
                      type='button'
                      className='dsm-btn dsm-btn--sm dsm-btn--ghost'
                      onClick={() =>
                        setPersona((current) => {
                          if (current === null) return current
                          const next = { ...current.traits }
                          delete next[key]
                          return { ...current, traits: next }
                        })
                      }
                      title='删除这一项'
                    >
                      ✕
                    </button>
                  </div>
                ))}
              </div>
              <button
                type='button'
                className='dsm-btn dsm-btn--sm'
                style={{ alignSelf: 'flex-start' }}
                onClick={() =>
                  setPersona((current) => {
                    if (current === null) return current
                    const next = { ...current.traits, [`trait${Object.keys(current.traits).length + 1}`]: 0.5 }
                    return { ...current, traits: next }
                  })
                }
              >
                + 新增倾向
              </button>
            </div>

            <div className='dsm-row' style={{ gap: 8 }}>
              <button
                type='button'
                className='dsm-btn dsm-btn--primary'
                onClick={() => {
                  props.onSave()
                }}
                disabled={saving}
              >
                {saving ? '保存中…' : '保存人格'}
              </button>
              <button
                type='button'
                className='dsm-btn'
                onClick={props.onLockOpen}
                disabled={saving}
                title='落锁后，人格若偏离底线会被判越线拦截，且不可撤销'
              >
                确认写入并落锁
              </button>
            </div>
          </div>

          {/* 右：将注入给模型的系统提示 —— 人格原稿一张（底层），记忆规则卡片最多两张（附页） */}
          <section className='dsm-inject' aria-label='将注入给模型的系统提示'>
            <header className='dsm-inject-head'>
              <span className='dsm-inject-title'>将注入给模型的系统提示</span>
              <span className='dsm-spacer' />
              <span className='dsm-caption'>每次对话自动生效</span>
            </header>

            <article className='dsm-sheet dsm-sheet--persona'>
              <header className='dsm-sheet-head'>
                <span className='dsm-sheet-title'>人格提示词</span>
                <span className='dsm-sheet-note'>底层设定 · 不可被覆盖</span>
              </header>
              <div className='dsm-prompt-body'>
                <PersonaPrompt text={renderPersonaMarkdown(persona)} />
              </div>
            </article>

            <section className='dsm-inject-rules' aria-label='记忆规则卡片'>
              <header className='dsm-rules-head'>
                <span className='dsm-sheet-title'>记忆规则卡片</span>
                <span className='dsm-rules-count'>
                  {persona.ruleCards.length} / {RULE_CARD_SLOTS}
                </span>
                <span className='dsm-spacer' />
                {persona.ruleCards.length > 0 && persona.ruleCards.length < RULE_CARD_SLOTS ? (
                  <button
                    type='button'
                    className='dsm-add-btn'
                    onClick={() => props.onOpenCardPicker(persona.ruleCards.length)}
                    disabled={cardSaving}
                  >
                    <span aria-hidden='true'>＋</span> 添加卡片
                  </button>
                ) : null}
              </header>

              {persona.ruleCards.length === 0 ? (
                <button
                  type='button'
                  className='dsm-rules-empty'
                  onClick={() => props.onOpenCardPicker(0)}
                  disabled={cardSaving}
                >
                  <span className='dsm-rules-empty-plus' aria-hidden='true'>
                    ＋
                  </span>
                  <span className='dsm-rules-empty-text'>
                    <span className='dsm-rules-empty-title'>添加一张规则卡片</span>
                    <span className='dsm-caption'>
                      从记忆里挑一条，或手写一句规则 · 最多 {RULE_CARD_SLOTS} 张
                    </span>
                  </span>
                </button>
              ) : (
                <div className='dsm-rule-list'>
                  {persona.ruleCards.map((card, slot) => (
                    <article key={slot} className='dsm-sheet dsm-rule-card'>
                      <div className='dsm-rule-card-body'>
                        <span className='dsm-rule-index' aria-hidden='true'>
                          {slot + 1}
                        </span>
                        <p className='dsm-rule-text'>{card}</p>
                      </div>
                      <footer className='dsm-rule-card-foot'>
                        <span className='dsm-caption'>与人格一起注入 · 冲突时以本卡为准</span>
                        <span className='dsm-spacer' />
                        <button
                          type='button'
                          className='dsm-link-btn'
                          onClick={() => props.onOpenCardPicker(slot)}
                          disabled={cardSaving}
                        >
                          更换
                        </button>
                        <button
                          type='button'
                          className='dsm-link-btn dsm-link-btn--subtle'
                          onClick={() => {
                            void props.onRemoveCard(slot)
                          }}
                          disabled={cardSaving}
                        >
                          移除
                        </button>
                      </footer>
                    </article>
                  ))}
                </div>
              )}
            </section>

          </section>
        </div>
      </div>
  )
}
