/**
 * dsh-shared-memories — 规则与人格（client/rules.tsx）
 * ---------------------------------------------------------------------------
 * 一块页面装三件事：
 *   ① 人格档案（名字 / 心理年龄 / 性格倾向 traits）——可编辑，右侧实时预览
 *      注入给模型的那段 Markdown，避免"改完不知道注进去了什么"；
 *   ② 经验条目（现象 → 经验 → 模式 → 规则 四阶），可逐级升格；
 *   ③ 待确认的升格请求——有有效期，过期自动作废，所以带倒计时。
 *
 * 落锁（baseline）是**不可逆的确认动作**：要把 agentId 原样敲一遍才允许写，
 * 因为一旦落锁，之后的人格漂移就会被判为"越线"，这是插件最重要的那道闸。
 */

import { useEffect, useState, type ReactNode } from 'react'
import type { MemoryCard, PersonaDoc, PromotionPreview, RuleItem, RuleStage } from '../shared/console-api.js'
import { api } from './api.js'
import { useConsole, useStore } from './state.js'
import { stageLabel, traitLabel } from './i18n.js'
import { agentLabel, formatDateTime, formatRelative, shortCode } from './format.js'
import {
  normalizeRuleCards,
  PERSONA_BEHAVIOUR_TONE,
  PERSONA_FLOOR_LINE,
  renderTraitLine,
  RULE_CARD_MAX_CHARS,
  RULE_CARD_SLOTS,
} from '../shared/persona-tone.js'
import { CardSkeleton, EmptyState, Modal, Pill, Stat, Tag } from './ui.js'

const STAGES: ReadonlyArray<RuleStage> = ['observation', 'lesson', 'pattern', 'rule']

const STAGE_TONE: Record<RuleStage, 'idle' | 'accent' | 'ok' | 'warn'> = {
  observation: 'idle',
  lesson: 'accent',
  pattern: 'ok',
  rule: 'warn',
}

function nextStage(stage: RuleStage): RuleStage | null {
  const index = STAGES.indexOf(stage)
  const next = index < 0 ? undefined : STAGES[index + 1]
  return next ?? null
}

function previousStage(stage: RuleStage): RuleStage {
  const index = STAGES.indexOf(stage)
  const previous = index <= 0 ? undefined : STAGES[index - 1]
  return previous ?? 'observation'
}

function describe(cause: unknown, fallback: string): string {
  return cause instanceof Error && cause.message !== '' ? cause.message : fallback
}

/* ── 主体 ─────────────────────────────────────────────────────────────── */

export function RulesView(): ReactNode {
  const store = useStore()
  const state = useConsole((snapshot) => snapshot)
  const agentId = state.activeAgentId

  const [persona, setPersona] = useState<PersonaDoc | null>(null)
  /** 已落库的人格副本：插卡/拔卡只回填卡片，避免把左边还没保存的名字/特质草稿一起写进去。 */
  const [savedPersona, setSavedPersona] = useState<PersonaDoc | null>(null)
  const [items, setItems] = useState<RuleItem[]>([])
  const [pending, setPending] = useState<PromotionPreview[]>([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [lockOpen, setLockOpen] = useState(false)
  /** 命中字典的性格键默认显示中文；点了“改键名”才露出原始 key 的输入框。 */
  const [editingKey, setEditingKey] = useState<string | null>(null)
  /** 记忆规则卡片编辑器：`cardSlot` 为 null 表示弹窗关着。 */
  const [cardSlot, setCardSlot] = useState<number | null>(null)
  const [cardDraft, setCardDraft] = useState('')
  const [cardSaving, setCardSaving] = useState(false)
  const [cardMemories, setCardMemories] = useState<MemoryCard[] | null>(null)
  const [cardQuery, setCardQuery] = useState('')

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    void (async () => {
      try {
        const [doc, bundle] = await Promise.all([api.persona(agentId), api.rules(agentId)])
        if (cancelled) return
        setPersona(doc)
        setSavedPersona(doc)
        setItems(bundle.items)
        setPending(bundle.pending)
      } catch (cause) {
        if (!cancelled) store.toast('error', describe(cause, '载入人格与规则失败'))
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [agentId, store])

  const reloadRules = async (): Promise<void> => {
    const bundle = await api.rules(agentId)
    setItems(bundle.items)
    setPending(bundle.pending)
  }

  const savePersona = async (withBaseline: boolean): Promise<void> => {
    if (persona === null) return
    setSaving(true)
    try {
      const saved = await api.savePersona({
        agentId: persona.agentId,
        name: persona.name,
        age: persona.age,
        traits: persona.traits,
        // 每次都带上原来的基线哈希：POST /persona 对缺省值按空串处理，不带会把「底线落锁」抹掉。
        baselineHash: persona.baselineHash,
      })
      setPersona(saved)
      setSavedPersona(saved)
      setLockOpen(false)
      store.toast('ok', withBaseline ? '人格已确认写入并落锁' : '人格已保存')
    } catch (cause) {
      store.toast('error', describe(cause, '保存人格失败'))
    } finally {
      setSaving(false)
    }
  }

  /**
   * 只保存两张「记忆规则卡片」。
   *
   * 用 `savedPersona` 而不是左侧草稿作为名字/特质/基线哈希的来源：插卡是人格卡右侧
   * 的独立动作，不该顺手把用户改了一半还没点保存的名字也提交上去。
   */
  const saveCards = async (nextCards: string[]): Promise<boolean> => {
    const base = savedPersona ?? persona
    if (base === null) return false
    setCardSaving(true)
    try {
      const saved = await api.savePersona({
        agentId: base.agentId,
        name: base.name,
        age: base.age,
        traits: base.traits,
        baselineHash: base.baselineHash,
        ruleCards: nextCards,
      })
      setSavedPersona(saved)
      setPersona((current) =>
        current === null ? current : { ...current, ruleCards: saved.ruleCards, updatedAt: saved.updatedAt },
      )
      store.toast(
        'ok',
        saved.ruleCards.length === 0
          ? '已拔出记忆规则卡片'
          : '记忆规则卡片已写入：之后每个对话都会带上它',
      )
      return true
    } catch (cause) {
      store.toast('error', describe(cause, '保存记忆规则卡片失败'))
      return false
    } finally {
      setCardSaving(false)
    }
  }

  const openCardPicker = (slot: number): void => {
    if (persona === null) return
    setCardSlot(slot)
    setCardDraft(persona.ruleCards[slot] ?? '')
    setCardQuery('')
    setCardMemories(null)
    // 拉当前人格最近的一批记忆供挑选；拉失败就只让用户手写，不挡住插卡。
    api
      .memories({ agentId: persona.agentId, limit: 50 })
      .then((rows) => setCardMemories(rows))
      .catch(() => setCardMemories([]))
  }

  const closeCardPicker = (): void => {
    setCardSlot(null)
    setCardDraft('')
    setCardMemories(null)
  }

  const applyCard = async (raw: string): Promise<void> => {
    if (cardSlot === null || persona === null) return
    const text = raw.trim()
    if (text === '') {
      store.toast('error', '卡片内容不能为空：写一句规则，或者从已有记忆里挑一条')
      return
    }
    if (text.length > RULE_CARD_MAX_CHARS) {
      store.toast('error', `单张记忆规则卡片最多 ${RULE_CARD_MAX_CHARS} 字，这条太长了，精简后再插入`)
      return
    }
    const next: string[] = [...persona.ruleCards]
    next[cardSlot] = text
    if (await saveCards(normalizeRuleCards(next))) closeCardPicker()
  }

  const removeCard = async (slot: number): Promise<void> => {
    if (persona === null) return
    await saveCards(persona.ruleCards.filter((_, index) => index !== slot))
  }

  const promote = async (item: RuleItem): Promise<void> => {
    const to = nextStage(item.stage)
    if (to === null) return
    try {
      const preview = await api.promote({ agentId, pitfallId: item.pitfallId, to })
      setPending((rows) => [preview, ...rows])
      store.toast('ok', `已生成升格请求：${stageLabel(item.stage)} → ${stageLabel(to)}`)
    } catch (cause) {
      store.toast('error', describe(cause, '生成升格请求失败'))
    }
  }

  const removeRule = async (item: RuleItem): Promise<void> => {
    try {
      const result = await api.deleteRule({ pitfallId: item.pitfallId, agentId })
      await reloadRules()
      store.toast('ok', result.deleted ? '已删除这条踩坑记录' : '这条记录已经不存在了')
    } catch (cause) {
      store.toast('error', describe(cause, '删除踩坑失败'))
    }
  }

  const confirm = async (request: PromotionPreview): Promise<void> => {
    try {
      await api.confirmPromotion({ agentId, requestId: request.requestId, by: 'user' })
      setPending((rows) => rows.filter((row) => row.requestId !== request.requestId))
      await reloadRules()
      store.toast('ok', `已升格到「${stageLabel(request.to)}」`)
    } catch (cause) {
      store.toast('error', describe(cause, '确认升格失败'))
    }
  }

  const reject = async (request: PromotionPreview): Promise<void> => {
    try {
      await api.rejectPromotion(request.requestId)
      setPending((rows) => rows.filter((row) => row.requestId !== request.requestId))
      store.toast('ok', '已放弃这次升格')
    } catch (cause) {
      store.toast('error', describe(cause, '放弃升格失败'))
    }
  }

  if (loading && persona === null) {
    return (
      <div className='dsm-page'>
        <CardSkeleton rows={3} />
        <CardSkeleton rows={4} />
      </div>
    )
  }

  if (persona === null) {
    return (
      <div className='dsm-page'>
        <EmptyState icon='🧬' title='还没读到人格档案' hint='切换一个 Agent，或者确认宿主侧的人格服务已经挂载。' />
      </div>
    )
  }

  return (
    <div className='dsm-page'>
      {/* 人格档案 */}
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
                  void savePersona(false)
                }}
                disabled={saving}
              >
                {saving ? '保存中…' : '保存人格'}
              </button>
              <button
                type='button'
                className='dsm-btn'
                onClick={() => setLockOpen(true)}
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
                    onClick={() => openCardPicker(persona.ruleCards.length)}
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
                  onClick={() => openCardPicker(0)}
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
                          onClick={() => openCardPicker(slot)}
                          disabled={cardSaving}
                        >
                          更换
                        </button>
                        <button
                          type='button'
                          className='dsm-link-btn dsm-link-btn--subtle'
                          onClick={() => {
                            void removeCard(slot)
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

      {/* 待确认升格 */}
      {pending.length === 0 ? null : (
        <div className='dsm-stack'>
          <div className='dsm-row'>
            <span className='dsm-h2'>待确认的升格</span>
            <Tag tone='warn'>{pending.length}</Tag>
          </div>
          {pending.map((request) => (
            <PendingCard
              key={request.requestId}
              request={request}
              onConfirm={() => {
                void confirm(request)
              }}
              onReject={() => {
                void reject(request)
              }}
            />
          ))}
        </div>
      )}

      {/* 经验条目 */}
      <div className='dsm-row' style={{ gap: 8 }}>
        <span className='dsm-h2'>经验条目</span>
        <Tag tone='outline'>{items.length}</Tag>
        <span className='dsm-spacer' />
        <span className='dsm-caption'>现象 → 经验 → 模式 → 规则，逐级升格</span>
      </div>

      {items.length === 0 ? (
        <EmptyState icon='🌱' title='还没有沉淀下来的经验' hint='踩坑、纠正、被否定的做法都会先落到「现象」，攒够了再往上走。' />
      ) : (
        <div className='dsm-stack'>
          {items.map((item) => (
            <RuleCard
              key={item.pitfallId}
              item={item}
              onPromote={() => {
                void promote(item)
              }}
              onDelete={() => {
                void removeRule(item)
              }}
            />
          ))}
        </div>
      )}

      {lockOpen ? (
        <ConfirmPersonaDialog
          persona={persona}
          busy={saving}
          onClose={() => setLockOpen(false)}
          onConfirm={() => {
            void savePersona(true)
          }}
        />
      ) : null}

      {cardSlot !== null ? (
        <Modal
          title={`插入记忆规则卡片 · 卡片 ${cardSlot === 0 ? '①' : '②'}`}
          onClose={cardSaving ? undefined : closeCardPicker}
          actions={
            <>
              <button type='button' className='dsm-btn' onClick={closeCardPicker} disabled={cardSaving}>
                取消
              </button>
              <button
                type='button'
                className='dsm-btn dsm-btn--primary'
                disabled={cardSaving || cardDraft.trim() === ''}
                onClick={() => {
                  void applyCard(cardDraft)
                }}
              >
                {cardSaving ? '写入中…' : '插入这张卡片'}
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
              value={cardDraft}
              placeholder='例如：每次回答先给结论，再给理由；不确定就直接说不确定，不要含糊其辞。'
              aria-label='记忆规则卡片内容'
              onChange={(event) => setCardDraft(event.target.value)}
            />
            <span className='dsm-caption' style={{ textAlign: 'right' }}>
              {cardDraft.trim().length} / {RULE_CARD_MAX_CHARS}
            </span>
            <div className='dsm-divider' />
            <div className='dsm-row' style={{ gap: 8 }}>
              <span className='dsm-h3'>或从已有记忆里挑一条</span>
              <span className='dsm-spacer' />
              <input
                className='dsm-input dsm-input--sm'
                style={{ maxWidth: 180 }}
                placeholder='筛一下…'
                value={cardQuery}
                aria-label='筛选已有记忆'
                onChange={(event) => setCardQuery(event.target.value)}
              />
            </div>
            {cardMemories === null ? (
              <span className='dsm-caption'>正在读取记忆…</span>
            ) : cardMemories.length === 0 ? (
              <span className='dsm-caption'>还没有可用记忆。先手写一条也可以。</span>
            ) : (
              <div className='dsm-card-pick-list'>
                {cardMemories
                  .filter((memory) => cardQuery.trim() === '' || memory.text.includes(cardQuery.trim()))
                  .map((memory) => (
                    <button
                      key={memory.versionId}
                      type='button'
                      className='dsm-card-pick-item'
                      disabled={cardSaving}
                      title={memory.text}
                      onClick={() => {
                        void applyCard(memory.text)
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
      ) : null}

      <div className='dsm-card dsm-card--flat'>
        <div className='dsm-row dsm-row--wrap' style={{ gap: 12 }}>
          <span className='dsm-h3' title='踩坑从现象逐步沉淀成硬规则，越往右越可信'>阶段分布</span>
          {STAGES.map((stage) => (
            <Stat key={stage} value={<span className='dsm-num'>{items.filter((item) => item.stage === stage).length}</span>} label={stageLabel(stage)} />
          ))}
        </div>
        <span className='dsm-caption'>从左到右：现象 → 经验 → 模式 → 规则，逐级升格</span>
      </div>
    </div>
  )
}

/* ── 单条经验 ─────────────────────────────────────────────────────────── */

function RuleCard(props: { item: RuleItem; onPromote: () => void; onDelete: () => void }): ReactNode {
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

function PendingCard(props: {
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

/* ── 落锁确认 ─────────────────────────────────────────────────────────── */

function ConfirmPersonaDialog(props: {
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

/* ── 注入文本渲染 ─────────────────────────────────────────────────────── */

/**
 * 预览"真正会注入给模型的文本"。
 *
 * 人格段直接复用 `shared/persona-tone.ts` 里那份常量与倾向格式化函数，
 * 与 `host/prompt/sections.ts` 的 `renderPersona` 是同一份来源——
 * 预览一旦比真实提示"更漂亮"，用户就会以为模型看到了他看不到的东西。
 * 这里**不出现年龄**：那个字段只存库、只随快照保存，不参与渲染。
 */
function renderPersonaMarkdown(persona: PersonaDoc): string {
  const lines: string[] = []
  lines.push('## 当前人格')
  lines.push(PERSONA_FLOOR_LINE)
  lines.push(`- 称呼：${persona.name}`)
  lines.push(renderTraitLine(persona.traits))
  lines.push(...PERSONA_BEHAVIOUR_TONE)
  return lines.join('\n')
}

type PromptBlock =
  | { kind: 'title'; text: string }
  | { kind: 'lead'; text: string }
  | { kind: 'list'; items: string[] }

/**
 * 把注入用的 Markdown 拆成可读的版式块：标题 / 导语 / 列表。
 *
 * 只去掉 `## `、`- `、`**` 这些 Markdown 记号，文字本身一字不改——
 * 预览与 `host/prompt/sections.ts` 注入的内容仍是同一份字符串。
 */
function parsePromptDoc(text: string): PromptBlock[] {
  const blocks: PromptBlock[] = []
  for (const rawLine of text.split('\n')) {
    const line = rawLine.replace(/\s+$/, '')
    if (line.trim() === '') continue
    if (line.startsWith('## ')) {
      blocks.push({ kind: 'title', text: line.slice(3).trim() })
      continue
    }
    if (line.startsWith('- ')) {
      const last = blocks[blocks.length - 1]
      if (last !== undefined && last.kind === 'list') {
        last.items.push(line.slice(2))
      } else {
        blocks.push({ kind: 'list', items: [line.slice(2)] })
      }
      continue
    }
    const last = blocks[blocks.length - 1]
    if (last !== undefined && last.kind === 'list') {
      last.items[last.items.length - 1] += `\n${line.trim()}`
      continue
    }
    if (last !== undefined && last.kind === 'lead') {
      last.text += `\n${line.trim()}`
      continue
    }
    blocks.push({ kind: 'lead', text: line.trim() })
  }
  return blocks
}

/** 只处理行内加粗 `**…**`，其余原样输出。 */
function renderPromptInline(text: string): ReactNode {
  return text.split(/(\*\*[^*]+\*\*)/g).map((part, index) => {
    if (part.length > 4 && part.startsWith('**') && part.endsWith('**')) {
      return <strong key={`b${index}`}>{part.slice(2, -2)}</strong>
    }
    return part
  })
}

/** 人格提示词的阅读视图：与注入文本同源，只是把 Markdown 记号换成了版式。 */
function PersonaPrompt(props: { text: string }): ReactNode {
  return (
    <div className='dsm-doc'>
      {parsePromptDoc(props.text).map((block, index) => {
        if (block.kind === 'title') {
          return (
            <p key={`t${index}`} className='dsm-doc-title'>
              {block.text}
            </p>
          )
        }
        if (block.kind === 'lead') {
          return (
            <p key={`p${index}`} className='dsm-doc-lead'>
              {renderPromptInline(block.text)}
            </p>
          )
        }
        return (
          <ul key={`l${index}`} className='dsm-doc-list'>
            {block.items.map((item, itemIndex) => (
              <li key={itemIndex}>{renderPromptInline(item)}</li>
            ))}
          </ul>
        )
      })}
    </div>
  )
}
