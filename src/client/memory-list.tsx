/**
 * dsh-shared-memories — 记忆总览（client/memory-list.tsx）
 * ---------------------------------------------------------------------------
 * 结构：筛选工具条 → 胶囊筛选区 → 记忆卡片流。
 *
 * 筛选策略刻意做成"客户端即时筛选"：`state.ts` 的 `filterMemories` 是纯函数，
 * 点一下胶囊立刻出结果，不用等一次 HTTP 往返。唯一例外是**跨 Agent 全局检索**——
 * 它必须回服务端取（要走审计与 globalToken），所以它单独走一次 `api.memories`。
 */

import { useMemo, useState, type ReactNode } from 'react'
import type { MemoryCard } from '../shared/console-api.js'
import { TOPIC_RULES, topicLabel } from '../shared/topics.js'
import { api } from './api.js'
import { filterMemories, useConsole, useStore, type ConsoleState } from './state.js'
import { EMOTION_ORDER, KIND_ORDER, distillLabel, emotionLabel, kindLabel, statusLabel } from './i18n.js'
import { agentLabel, formatDateTime, shortCode, shortId, trustLevel } from './format.js'
import { CardSkeleton, EmotionChip, EmptyState, Modal, Pill, SearchIcon, Stat, StatusDot, Tag, TrustBar } from './ui.js'

/* ── 配色 --- 只用来给胶囊小圆点上色，真正的颜色定义在 styles.ts ────────── */

const EMOTION_DOT: Record<string, string> = {
  joy: 'var(--dsm-joy)',
  anxiety: 'var(--dsm-anxiety)',
  frustration: 'var(--dsm-frustration)',
  pride: 'var(--dsm-pride)',
  curiosity: 'var(--dsm-curiosity)',
  anger: 'var(--dsm-anger)',
  sadness: 'var(--dsm-sadness)',
  neutral: 'var(--dsm-neutral)',
}

const STATUS_TONE: Record<MemoryCard['status'], 'ok' | 'warn' | 'danger' | 'idle' | 'accent'> = {
  active: 'ok',
  merged: 'accent',
  quarantined: 'danger',
  forgotten: 'idle',
}

const STATUS_DOT: Record<MemoryCard['status'], 'ok' | 'warn' | 'danger' | 'idle'> = {
  active: 'ok',
  merged: 'idle',
  quarantined: 'danger',
  forgotten: 'idle',
}

/* ── 主体 ─────────────────────────────────────────────────────────────── */

export function MemoryView(): ReactNode {
  const store = useStore()
  const state = useConsole((snapshot) => snapshot)
  const [editing, setEditing] = useState<MemoryCard | null>(null)
  const [editingText, setEditingText] = useState<MemoryCard | null>(null)
  const [grouped, setGrouped] = useState(true)
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({})

  const visible = filterMemories(state)
  const total = state.memories.length
  const filtering =
    state.filters.kinds.length > 0 ||
    state.filters.emotions.length > 0 ||
    state.filters.topics.length > 0 ||
    state.filters.statuses.length > 0 ||
    state.filters.query.trim() !== '' ||
    state.filters.trustMin > 0

  const clearFilters = (): void =>
    store.setFilters({ kinds: [], emotions: [], topics: [], statuses: [], query: '', trustMin: 0 })

  /** 主题胶囊：只列当前已载入记忆里真的出现过的，按出现次数排。 */
  const topicOptions = useMemo(() => {
    const counts = new Map<string, number>()
    for (const card of state.memories) {
      for (const topic of card.topics) counts.set(topic, (counts.get(topic) ?? 0) + 1)
    }
    const order = new Map(TOPIC_RULES.map((rule, index) => [rule.id, index]))
    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1] || (order.get(a[0]) ?? 99) - (order.get(b[0]) ?? 99))
      .map(([id]) => id)
  }, [state.memories])

  /** 来源一律显示人名；查不到（跨 Agent 检索时对方未注册）就退回 4 位代号。 */
  const agentName = (agentId: string): string => {
    const found = state.agents.find((agent) => agent.agentId === agentId)
    if (found !== undefined) return agentLabel(found)
    return `Agent · ${shortCode(agentId, 4)}`
  }

  /** 类型/情感胶囊的候选集合：只列"当前 Agent 真的有数据"的，外加用户已经选中的
   *  ——否则一排永远点不出结果的死胶囊（点完列表直接空），而选中项又必须留着才能取消。 */
  const presentKinds = new Set(state.memories.map((card) => card.kind))
  const presentEmotions = new Set(
    state.memories.flatMap((card) => (card.emotion === null ? [] : [card.emotion.label])),
  )
  const kindOptions = KIND_ORDER.filter(
    (kind) => presentKinds.has(kind) || state.filters.kinds.includes(kind),
  )
  const emotionOptions = EMOTION_ORDER.filter(
    (emotion) => presentEmotions.has(emotion) || state.filters.emotions.includes(emotion),
  )

  const toggleGlobal = async (): Promise<void> => {
    const next = !state.filters.global
    store.setFilters({ global: next })
    try {
      const rows = await api.memories({ agentId: state.activeAgentId, global: next })
      store.patch({ memories: rows })
      store.toast('ok', next ? '已切换到跨 Agent 全局检索（本次有审计记录）' : '已回到当前 Agent 的记忆')
    } catch (cause) {
      store.setFilters({ global: !next })
      store.toast('error', cause instanceof Error ? cause.message : '切换检索范围失败')
    }
  }

  const reload = async (): Promise<void> => {
    try {
      const rows = await api.memories({ agentId: state.activeAgentId, global: state.filters.global })
      store.patch({ memories: rows })
    } catch (cause) {
      store.toast('error', cause instanceof Error ? cause.message : '重载记忆失败')
    }
  }

  const forget = async (memory: MemoryCard): Promise<void> => {
    try {
      const result = await api.forgetMemory({ entityId: memory.entityId, agentId: memory.agentId })
      store.toast('ok', result.forgotten ? '已删除这条记忆' : '这条记忆已经不存在了')
      await reload()
    } catch (cause) {
      store.toast('error', cause instanceof Error ? cause.message : '删除失败')
    }
  }

  return (
    <div className='dsm-page'>
      <div className='dsm-card dsm-card--flat'>
        <div className='dsm-row dsm-row--wrap' style={{ gap: 10 }}>
          <span className='dsm-h2'>记忆总览</span>
          <span className='dsm-spacer' />
          <span className='dsm-caption'>这个 Agent 记住的事：可搜索、筛选，按信任度排序</span>
        </div>
      </div>

      {/* 概览先行：先看"有多少、都在讲什么"，再决定要不要翻条目 */}
      <MemoryOverview
        state={state}
        visible={visible}
        onPickKind={(kind) => store.toggleFilterValue('kinds', kind)}
        onPickTopic={(id) => store.toggleFilterValue('topics', id)}
      />

      {/* 工具条：检索范围 / 筛选门槛 / 结果计数 */}
      <div className='dsm-card dsm-card--flat'>
        <div className='dsm-row dsm-row--wrap' style={{ gap: 10 }}>
          <span className='dsm-field-label' style={{ width: '100%' }}>检索范围</span>
          <div className='dsm-search'>
            <span className='dsm-search-icon'>
              <SearchIcon />
            </span>
            <input
              className='dsm-input'
              placeholder='搜索记忆内容或主题…'
              value={state.filters.query}
              onChange={(event) => store.setFilters({ query: event.target.value })}
            />
          </div>
          <Pill
            label={state.filters.global ? '全局检索：开' : '仅当前 Agent'}
            active={state.filters.global}
            onClick={() => {
              void toggleGlobal()
            }}
            quiet
            title='全局检索能搜到其他会话的记忆，且每次都会留审计记录'
          />
        </div>

        <div className='dsm-row dsm-row--wrap' style={{ gap: 14, marginTop: 12 }}>
          <div className='dsm-col' style={{ gap: 4, flex: '1 1 220px' }}>
            <span className='dsm-field-label' title='低于这个信任度的记忆会被隐藏'>
              最低信任度 <span className='dsm-num'>{state.filters.trustMin.toFixed(2)}</span>
            </span>
            <input
              className='dsm-range'
              type='range'
              min={0}
              max={1}
              step={0.05}
              value={state.filters.trustMin}
              onChange={(event) => store.setFilters({ trustMin: Number(event.target.value) })}
            />
          </div>
          <div className='dsm-stats'>
            <Stat value={<span className='dsm-num'>{total}</span>} label='已载入' />
            <Stat value={<span className='dsm-num'>{visible.length}</span>} label='符合筛选' />
          </div>
        </div>
      </div>

      {/* 胶囊筛选 */}
      <div className='dsm-card dsm-card--flat dsm-stack' style={{ gap: 12 }}>
        <div className='dsm-filter-block'>
          <span className='dsm-filter-label'>记忆类型</span>
          <div className='dsm-pill-row'>
            {kindOptions.map((kind) => (
              <Pill
                key={kind}
                label={kindLabel(kind)}
                active={state.filters.kinds.includes(kind)}
                onClick={() => store.toggleFilterValue('kinds', kind)}
              />
            ))}
          </div>
        </div>
        <div className='dsm-filter-block'>
          <span className='dsm-filter-label'>情感色彩</span>
          <div className='dsm-pill-row'>
            {emotionOptions.map((emotion) => (
              <Pill
                key={emotion}
                label={emotionLabel(emotion)}
                dot={EMOTION_DOT[emotion] ?? 'var(--dsm-neutral)'}
                active={state.filters.emotions.includes(emotion)}
                onClick={() => store.toggleFilterValue('emotions', emotion)}
              />
            ))}
          </div>
        </div>
        {topicOptions.length === 0 && state.filters.topics.length === 0 ? null : (
          <div className='dsm-filter-block'>
            <span className='dsm-filter-label'>主题（按正文自动归类）</span>
            <div className='dsm-pill-row'>
              {[...new Set([...topicOptions, ...state.filters.topics])].map((topic) => (
                <Pill
                  key={topic}
                  label={topicLabel(topic)}
                  active={state.filters.topics.includes(topic)}
                  onClick={() => store.toggleFilterValue('topics', topic)}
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
                active={state.filters.statuses.includes(status)}
                onClick={() => store.toggleFilterValue('statuses', status)}
              />
            ))}
          </div>
        </div>
        {filtering ? (
          <div className='dsm-row dsm-row--wrap' style={{ gap: 8 }}>
            <span className='dsm-caption'>正在按 {visible.length} / {total} 条展示</span>
            <span className='dsm-spacer' />
            <button
              type='button'
              className='dsm-btn dsm-btn--sm dsm-btn--ghost'
              onClick={clearFilters}
            >
              清除筛选
            </button>
          </div>
        ) : null}
      </div>

      {/* 列表 */}
      {state.status === 'loading' && total === 0 ? (
        <div className='dsm-stack'>
          <CardSkeleton rows={3} />
          <CardSkeleton rows={4} />
          <CardSkeleton rows={2} />
        </div>
      ) : visible.length === 0 ? (
        total === 0 ? (
          <EmptyState
            icon='🫧'
            title='这个 Agent 还没有任何记忆'
            hint='当它完成一次会话、或者你手动保存一次之后，条目会出现在这里。'
          />
        ) : (
          <EmptyState
            icon='🔍'
            title='没有符合当前筛选的记忆'
            hint='把类型或情感胶囊放开一点，或者把最低信任度调低。'
            action={{ label: '清除筛选', onClick: clearFilters }}
          />
        )
      ) : (
        <>
          <div className='dsm-row dsm-row--wrap' style={{ gap: 8 }}>
            <span className='dsm-caption'>共 {visible.length} 条 · 按类型折叠，点标题展开</span>
            <span className='dsm-spacer' />
            <Pill label='分组' active={grouped} onClick={() => setGrouped(true)} />
            <Pill label='平铺' active={!grouped} onClick={() => setGrouped(false)} />
          </div>

          {grouped ? (
            <div className='dsm-stack'>
              {groupByKind(visible).map((group) => {
                const open = openGroups[group.kind] === true
                return (
                  <section key={group.kind} className='dsm-card dsm-card--flat'>
                    <button
                      type='button'
                      className='dsm-group-head'
                      onClick={() => setOpenGroups((prev) => ({ ...prev, [group.kind]: !open }))}
                    >
                      <span className='dsm-group-caret'>{open ? '▾' : '▸'}</span>
                      <span className='dsm-h3'>{kindLabel(group.kind)}</span>
                      <Tag tone='outline'>{group.items.length} 条</Tag>
                      <span className='dsm-spacer' />
                      <span className='dsm-caption'>{group.hint}</span>
                    </button>
                    {open ? (
                      <div className='dsm-stack' style={{ marginTop: 10 }}>
                        {group.items.map((memory) => (
                          <MemoryCardView
                            key={memory.versionId}
                            memory={memory}
                            agentName={agentName(memory.agentId)}
                            onEditEmotion={() => setEditing(memory)}
                            onEditText={() => setEditingText(memory)}
                            onDelete={() => {
                              void forget(memory)
                            }}
                          />
                        ))}
                      </div>
                    ) : (
                      <ul className='dsm-preview-list'>
                        {group.items.slice(0, 3).map((memory) => (
                          <li key={memory.versionId}>{previewText(memory.text)}</li>
                        ))}
                        {group.items.length > 3 ? (
                          <li className='dsm-preview-more'>还有 {group.items.length - 3} 条，点标题展开</li>
                        ) : null}
                      </ul>
                    )}
                  </section>
                )
              })}
            </div>
          ) : (
            <div className='dsm-stack'>
              {visible.map((memory) => (
                <MemoryCardView
                  key={memory.versionId}
                  memory={memory}
                  agentName={agentName(memory.agentId)}
                  onEditEmotion={() => setEditing(memory)}
                  onEditText={() => setEditingText(memory)}
                  onDelete={() => {
                    void forget(memory)
                  }}
                />
              ))}
            </div>
          )}
        </>
      )}

      {editing === null ? null : (
        <EmotionDialog
          memory={editing}
          onClose={() => setEditing(null)}
          onSaved={async () => {
            setEditing(null)
            await reload()
            store.toast('ok', '情感标签已修正')
          }}
        />
      )}

      {editingText === null ? null : (
        <EditTextDialog
          memory={editingText}
          onClose={() => setEditingText(null)}
          onSaved={async () => {
            setEditingText(null)
            await reload()
            store.toast('ok', '记忆正文已更新')
          }}
        />
      )}
    </div>
  )
}

/* ── 概览：先看分布，再决定翻哪一叠 ──────────────────────────────────── */

const DAY = 24 * 60 * 60 * 1000

const KIND_HINT: Record<string, string> = {
  fact: '客观事实与状态',
  pitfall: '踩过的坑与教训',
  decision: '已经定下来的做法',
  preference: '口味与习惯',
  episode: '一段经过',
}

function previewText(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length <= 78 ? flat : `${flat.slice(0, 78)}…`
}

function groupByKind(memories: MemoryCard[]): Array<{ kind: string; items: MemoryCard[]; hint: string }> {
  const buckets = new Map<string, MemoryCard[]>()
  for (const card of memories) {
    const list = buckets.get(card.kind)
    if (list) list.push(card)
    else buckets.set(card.kind, [card])
  }
  const known = KIND_ORDER.filter((kind) => buckets.has(kind))
  const unknown = [...buckets.keys()].filter((kind) => !(KIND_ORDER as readonly string[]).includes(kind)).sort()
  return [...known, ...unknown].map((kind) => ({
    kind,
    items: buckets.get(kind) ?? [],
    hint: KIND_HINT[kind] ?? '',
  }))
}

/**
 * 概览卡片：四条数字 + 类型分布 + 主题分布 + 近七天写入。
 * 全部由已载入的记忆现算，不发额外请求；数字点击即筛选。
 */
function MemoryOverview(props: {
  state: ConsoleState
  /** 已过滤的集合：概览必须和下面的列表说同一件事（否则"类型分布 914"、
   *  列表只有 12 条，用户第一反应是这页坏了）。 */
  visible: readonly MemoryCard[]
  onPickKind: (kind: string) => void
  onPickTopic: (topic: string) => void
}): ReactNode {
  const { state, visible } = props
  // 固定一次"现在"：写进 useMemo 依赖里每次都变，缓存等于没有；跨零点也不会自己刷，
  // 但这是纯展示的"近 7 天"，下次进面板自然重算。
  const [now] = useState(() => Date.now())
  const active = visible.filter((card) => card.status === 'active')
  // 与下面的"近 7 天写入"同口径：都算窗口内写入的全部状态，否则同一张卡两个数对不上。
  const fresh = visible.filter((card) => now - card.validFrom <= 7 * DAY).length
  const sleeping = active.filter((card) => card.lastRecalledAt === 0).length
  const forgotten = visible.filter((card) => card.status === 'forgotten').length

  const kindCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const card of visible) counts.set(card.kind, (counts.get(card.kind) ?? 0) + 1)
    return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6)
  }, [visible])

  const topicCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const card of visible) {
      for (const topic of card.topics) counts.set(topic, (counts.get(topic) ?? 0) + 1)
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8)
  }, [visible])

  const days = useMemo(() => {
    const buckets = Array.from({ length: 7 }, (_, index) => {
      const start = new Date(now - (6 - index) * DAY)
      start.setHours(0, 0, 0, 0)
      return { label: `${start.getMonth() + 1}/${start.getDate()}`, count: 0, from: start.getTime() }
    })
    for (const card of visible) {
      for (let index = buckets.length - 1; index >= 0; index -= 1) {
        const bucket = buckets[index]
        if (bucket && card.validFrom >= bucket.from) {
          bucket.count += 1
          break
        }
      }
    }
    return buckets
  }, [visible, now])

  const maxKind = Math.max(1, ...kindCounts.map(([, n]) => n))
  const maxDay = Math.max(1, ...days.map((day) => day.count))

  return (
    <div className='dsm-card dsm-card--flat dsm-overview'>
      <div className='dsm-overview-stats'>
        <Stat value={<span className='dsm-num'>{active.length}</span>} label='活跃' />
        <Stat value={<span className='dsm-num'>{fresh}</span>} label='近 7 天新增' />
        <Stat value={<span className='dsm-num'>{sleeping}</span>} label='还没被用到' />
        <Stat value={<span className='dsm-num'>{forgotten}</span>} label='已遗忘' />
      </div>

      <div className='dsm-overview-grid'>
        <div className='dsm-overview-col'>
          <span className='dsm-filter-label'>类型分布（点一下筛选）</span>
          {kindCounts.length === 0 ? <span className='dsm-caption'>还没有记忆</span> : null}
          {kindCounts.map(([kind, count]) => (
            <button
              key={kind}
              type='button'
              className={
                state.filters.kinds.includes(kind) ? 'dsm-bar-row dsm-bar-row--active' : 'dsm-bar-row'
              }
              aria-pressed={state.filters.kinds.includes(kind)}
              onClick={() => props.onPickKind(kind)}
            >
              <span className='dsm-bar-label'>{kindLabel(kind)}</span>
              <span className='dsm-bar-track'>
                <span className='dsm-bar-fill' style={{ width: `${Math.round((count / maxKind) * 100)}%` }} />
              </span>
              <span className='dsm-bar-value'>{count}</span>
            </button>
          ))}
        </div>

        <div className='dsm-overview-col'>
          <span className='dsm-filter-label'>主题分布（按正文自动归类，点一下筛选）</span>
          <div className='dsm-pill-row'>
            {topicCounts.length === 0 ? <span className='dsm-caption'>暂无主题</span> : null}
            {topicCounts.map(([topic, count]) => (
              <Pill
                key={topic}
                label={`${topicLabel(topic)} · ${count}`}
                active={state.filters.topics.includes(topic)}
                onClick={() => props.onPickTopic(topic)}
              />
            ))}
          </div>
          <span className='dsm-filter-label' style={{ marginTop: 10 }}>近 7 天写入</span>
          <div className='dsm-spark'>
            {days.map((day) => (
              <span key={day.label} className='dsm-spark-col' title={`${day.label} · ${day.count} 条`}>
                <span className='dsm-spark-bar' style={{ height: `${Math.max(2, Math.round((day.count / maxDay) * 42))}px` }} />
                <span className='dsm-spark-label'>{day.label}</span>
              </span>
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}

/* ── 单条记忆卡片 ─────────────────────────────────────────────────────── */

function MemoryCardView(props: {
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

/* ── 情感修正弹层 ─────────────────────────────────────────────────────── */

const INTENSITY_STEPS = [0.2, 0.4, 0.6, 0.8, 1] as const

function EmotionDialog(props: {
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

/* ── 记忆正文编辑弹层 ─────────────────────────────────────────────────── */

function EditTextDialog(props: {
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
