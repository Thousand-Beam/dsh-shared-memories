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
import type {
  MemoryCard,
  PersonaDoc,
  PromotionPreview,
  RuleItem,
} from '../shared/console-api.js'
import { api } from './api.js'
import { useConsole, useStore } from './state.js'
import { stageLabel } from './i18n.js'
import { normalizeRuleCards, RULE_CARD_MAX_CHARS } from '../shared/persona-tone.js'
import { CardSkeleton, EmptyState, Stat, Tag } from './ui.js'
import { ConfirmPersonaDialog } from './rules/persona-dialog.js'
import { PersonaCard } from './rules/persona-card.js'
import { RuleCardPicker } from './rules/rule-card-picker.js'
import { PendingCard, RuleCard, STAGES, nextStage } from './rules/rule-cards.js'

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
      <PersonaCard
        persona={persona}
        editingKey={editingKey}
        saving={saving}
        cardSaving={cardSaving}
        setPersona={setPersona}
        setEditingKey={setEditingKey}
        onSave={() => {
          void savePersona(false)
        }}
        onLockOpen={() => setLockOpen(true)}
        onOpenCardPicker={openCardPicker}
        onRemoveCard={(slot) => {
          void removeCard(slot)
        }}
      />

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

      {cardSlot === null ? null : (
        <RuleCardPicker
          slot={cardSlot}
          draft={cardDraft}
          saving={cardSaving}
          memories={cardMemories}
          query={cardQuery}
          onDraftChange={setCardDraft}
          onQueryChange={setCardQuery}
          onClose={closeCardPicker}
          onApply={(raw) => {
            void applyCard(raw)
          }}
        />
      )}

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
