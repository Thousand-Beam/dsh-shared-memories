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
import { TOPIC_RULES } from '../shared/topics.js'
import { api } from './api.js'
import { filterMemories, useConsole, useStore } from './state.js'
import { EMOTION_ORDER, KIND_ORDER, kindLabel } from './i18n.js'
import { agentLabel, shortCode } from './format.js'
import { CardSkeleton, EmptyState, Pill, SearchIcon, Stat, Tag } from './ui.js'
import { groupByKind, previewText } from './memory/grouping.js'
import { MemoryFilters } from './memory/memory-filters.js'
import { MemoryOverview } from './memory/memory-overview.js'
import { MemoryCardView } from './memory/memory-card.js'
import { EmotionDialog } from './memory/emotion-dialog.js'
import { EditTextDialog } from './memory/edit-text-dialog.js'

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
      <MemoryFilters
        filters={state.filters}
        kindOptions={kindOptions}
        emotionOptions={emotionOptions}
        topicOptions={topicOptions}
        filtering={filtering}
        visibleCount={visible.length}
        total={total}
        onToggle={(key, value) => store.toggleFilterValue(key, value)}
        onClearFilters={clearFilters}
      />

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
