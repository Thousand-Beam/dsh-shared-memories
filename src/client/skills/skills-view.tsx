import { useEffect, useMemo, useState, type ReactNode } from 'react'
import type { InstalledSkillDto, SkillBindingDto, SkillsViewDto } from '../../shared/console-api.js'
import { api } from '../api.js'
import { useConsole, useStore } from '../state.js'
import { SkillPicker } from './skill-picker.js'
import { findInstalledSkill, sourceLabel } from './skill-meta.js'

function describe(cause: unknown, fallback: string): string {
  return cause instanceof Error && cause.message !== '' ? cause.message : fallback
}

function SkillGlyph(): ReactNode {
  return (
    <svg width='18' height='18' viewBox='0 0 24 24' fill='none' stroke='currentColor' strokeWidth='1.6' strokeLinecap='round' strokeLinejoin='round' aria-hidden='true'>
      <path d='M10.5 4.5c.72 4.2 2.7 6.18 6.9 6.9-4.2.72-6.18 2.7-6.9 6.9-.72-4.2-2.7-6.18-6.9-6.9 4.2-.72 6.18-2.7 6.9-6.9Z' />
      <path d='M18.2 15.2v3.6M16.4 17h3.6' />
    </svg>
  )
}

function CloseGlyph(): ReactNode {
  return (
    <svg width='14' height='14' viewBox='0 0 16 16' fill='none' stroke='currentColor' strokeWidth='1.5' strokeLinecap='round' aria-hidden='true'>
      <path d='M4 4l8 8M12 4l-8 8' />
    </svg>
  )
}

interface SkillCardProps {
  item: SkillBindingDto
  meta: InstalledSkillDto | undefined
  busy: boolean
  onToggle: () => void
  onRemove: () => void
}

function SkillCard(props: SkillCardProps): ReactNode {
  const { item, meta, busy } = props
  const description = meta?.description || meta?.whenToUse || '这个技能没有提供说明。'
  const shortcut = meta?.whenToUse || undefined
  return (
    <article className={`dsm-sheet dsm-skills-card${item.enabled ? '' : ' dsm-skills-card--off'}${busy ? ' dsm-skills-card--busy' : ''}`}>
      <div className='dsm-skills-card-head'>
        <span className='dsm-skills-glyph' aria-hidden='true'><SkillGlyph /></span>
        <div className='dsm-skills-card-id'>
          <div className='dsm-skills-card-title'>
            <h2>{item.skillId}</h2>
            {item.version !== '' ? <span className='dsm-skills-version'>{item.version}</span> : null}
          </div>
          <div className='dsm-skills-card-tags'>
            {meta === undefined ? (
              <span className='dsm-skills-chip'>元数据未找到</span>
            ) : (
              <>
                <span className='dsm-skills-chip dsm-skills-chip--source'>{sourceLabel(meta.source)}</span>
                {meta.modelInvocable ? (
                  <span className='dsm-skills-chip'>模型可调用</span>
                ) : (
                  <span className='dsm-skills-chip'>仅手动调用</span>
                )}
              </>
            )}
          </div>
        </div>
        <button
          type='button'
          className='dsm-skills-switch'
          role='switch'
          aria-checked={item.enabled}
          aria-label={`${item.enabled ? '停用' : '启用'}技能 ${item.skillId}`}
          title={item.enabled ? '停用这个技能' : '启用这个技能'}
          disabled={busy}
          onClick={props.onToggle}
        >
          <span className='dsm-skills-switch-knob' aria-hidden='true' />
        </button>
      </div>
      <p className='dsm-skills-desc' title={description}>{description}</p>
      <footer className='dsm-skills-card-foot'>
        <span className='dsm-skills-state'>
          <span className='dsm-skills-state-dot' aria-hidden='true' />
          {item.enabled ? '已启用 · 会注入系统提示' : '已停用 · 系统提示中标记为停用'}
        </span>
        <button
          type='button'
          className='dsm-skills-remove'
          disabled={busy}
          onClick={props.onRemove}
          title={shortcut === undefined ? `移除技能 ${item.skillId}` : `${shortcut}\n\n点击移除技能`}
        >
          {busy ? '处理中…' : '移除'}
        </button>
      </footer>
    </article>
  )
}

/**
 * 顶层「技能」页：把技能从人格注入区的附属区块独立出来。
 * 左边继续给人格/规则，技能有自己的空间——挑一个、开或关、给它换掉。
 */
export function SkillsView(): ReactNode {
  const store = useStore()
  const agentId = useConsole((state) => state.activeAgentId)
  const [bundle, setBundle] = useState<SkillsViewDto | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [busySkillId, setBusySkillId] = useState<string | null>(null)
  const [pickerOpen, setPickerOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [reloadKey, setReloadKey] = useState(0)

  useEffect(() => {
    if (agentId === '') {
      setBundle(null)
      setLoading(false)
      return
    }
    let cancelled = false
    setLoading(true)
    setError(null)
    setBundle(null)
    setBusySkillId(null)
    setPickerOpen(false)
    setQuery('')
    api.skills(agentId)
      .then((doc) => {
        if (!cancelled) setBundle(doc)
      })
      .catch((cause: unknown) => {
        if (cancelled) return
        setError(describe(cause, '读取技能失败'))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [agentId, reloadKey])

  const bound = useMemo(() => bundle?.items ?? [], [bundle])
  const catalog = useMemo(() => bundle?.catalog.items ?? [], [bundle])
  const available = bundle?.catalog.available === true
  const enabledCount = bound.filter((item) => item.enabled).length
  const addableCount = catalog.filter((item) => !bound.some((b) => b.skillId === item.skillId)).length
  const busy = busySkillId !== null

  const mutateSkill = async (
    body: {
      action: 'bind' | 'unbind' | 'toggle'
      skillId: string
      version?: string
      enabled?: boolean
    },
    successMessage: string,
  ): Promise<boolean> => {
    if (agentId === '') return false
    setBusySkillId(body.skillId)
    try {
      const result = await api.writeSkill({ agentId, ...body })
      setBundle((current) => (
        current === null
          ? current
          : { ...current, agentId: result.agentId, workspaceId: result.workspaceId, items: result.items }
      ))
      store.toast('ok', successMessage)
      return true
    } catch (cause) {
      store.toast('error', describe(cause, '技能设置保存失败'))
      return false
    } finally {
      setBusySkillId(null)
    }
  }

  const bindSkill = async (skill: InstalledSkillDto): Promise<void> => {
    if (await mutateSkill({ action: 'bind', skillId: skill.skillId }, `已添加技能 ${skill.skillId}：之后的对话会带上它`)) {
      setPickerOpen(false)
      setQuery('')
    }
  }

  const toggleSkill = async (item: SkillBindingDto): Promise<void> => {
    const next = !item.enabled
    await mutateSkill(
      { action: 'toggle', skillId: item.skillId, enabled: next },
      next ? `已启用技能 ${item.skillId}` : `已停用技能 ${item.skillId}`,
    )
  }

  const removeSkill = async (item: SkillBindingDto): Promise<void> => {
    await mutateSkill({ action: 'unbind', skillId: item.skillId }, `已移除技能 ${item.skillId}`)
  }

  const openPicker = (): void => {
    if (bundle === null || busy) return
    setQuery('')
    setPickerOpen(true)
  }

  return (
    <div className='dsm-page dsm-skills-page'>
      <header className='dsm-skills-hero'>
        <div className='dsm-skills-hero-copy'>
          <span className='dsm-skills-eyebrow'>Agent 能力</span>
          <h1 className='dsm-skills-title'>技能</h1>
          <p className='dsm-skills-lead'>
            挑一些做事的方法。启用后会与人格、规则一起写进这个 Agent 的系统提示，每一轮对话都按这些方法工作。
          </p>
        </div>
        <div className='dsm-skills-hero-side'>
          <div className='dsm-skills-metrics' aria-label='技能统计'>
            <div className='dsm-skills-metric'>
              <span className='dsm-skills-metric-value'>{enabledCount}</span>
              <span className='dsm-skills-metric-label'>启用中</span>
            </div>
            <div className='dsm-skills-metric'>
              <span className='dsm-skills-metric-value'>{bound.length}</span>
              <span className='dsm-skills-metric-label'>已绑定</span>
            </div>
            <div className='dsm-skills-metric'>
              <span className='dsm-skills-metric-value'>{available ? addableCount : '—'}</span>
              <span className='dsm-skills-metric-label'>可添加</span>
            </div>
          </div>
          <button
            type='button'
            className='dsm-btn dsm-btn--primary dsm-skills-add'
            onClick={openPicker}
            disabled={bundle === null || busy}
          >
            <span aria-hidden='true'>＋</span> 添加技能
          </button>
        </div>
      </header>

      <div className='dsm-skills-bar'>
        <span className='dsm-skills-connection' data-on={available ? 'true' : 'false'}>
          <span className='dsm-skills-pulse' aria-hidden='true' />
          {bundle === null
            ? '正在连接 DSH 技能库…'
            : available
              ? `已连接 DSH 技能库 · ${catalog.length} 个已安装`
              : '未连接 DSH 技能库'}
        </span>
        <span className='dsm-caption'>生效时机：每轮对话 · 无需重启</span>
      </div>

      {loading ? (
        <div className='dsm-skills-grid' aria-busy='true' aria-label='正在读取技能'>
          {[0, 1, 2].map((index) => (
            <div key={index} className='dsm-sheet dsm-skills-skeleton'>
              <div className='dsm-skills-skeleton-head'>
                <span className='dsm-skel' style={{ width: 38, height: 38, borderRadius: 12 }} />
                <div className='dsm-skills-skeleton-copy'>
                  <span className='dsm-skel' style={{ width: '42%', height: 15 }} />
                  <span className='dsm-skel' style={{ width: '30%', height: 11 }} />
                </div>
              </div>
              <span className='dsm-skel' style={{ width: '94%', height: 12 }} />
              <span className='dsm-skel' style={{ width: '72%', height: 12 }} />
              <span className='dsm-skel' style={{ width: '100%', height: 1 }} />
            </div>
          ))}
        </div>
      ) : error !== null ? (
        <section className='dsm-sheet dsm-skills-state-card' role='alert'>
          <span className='dsm-skills-state-glyph'>!</span>
          <h2>技能目录暂时没读到</h2>
          <p>{error}</p>
          <button type='button' className='dsm-btn' onClick={() => setReloadKey((value) => value + 1)}>重新读取</button>
        </section>
      ) : bound.length === 0 ? (
        <section className='dsm-sheet dsm-skills-empty'>
          <span className='dsm-skills-empty-glyph' aria-hidden='true'><SkillGlyph /></span>
          <h2>{available ? '还没有绑定技能' : '这个 Agent 还没有技能'}</h2>
          <p>
            {available
              ? '从已安装的技能库里挑一个。它会在需要的时候告诉 Agent 该怎么做，不需要时也可以随时停用。'
              : '当前宿主没有提供已安装技能目录，暂时没法从这里添加。已有绑定或之后版本支持时会出现在这里。'}
          </p>
          {available ? (
            <>
              <button type='button' className='dsm-btn dsm-btn--primary' onClick={openPicker}>
                <span aria-hidden='true'>＋</span> 从技能库添加
              </button>
              <span className='dsm-skills-empty-hint'>技能会随人格一起注入 · 冲突时人格与规则优先</span>
            </>
          ) : null}
        </section>
      ) : (
        <>
          {!available ? (
            <div className='dsm-sheet dsm-skills-notice' role='status'>
              当前宿主没有提供已安装技能目录：已经绑定过的技能仍可在这里启停或移除，但暂时无法浏览新技能。
            </div>
          ) : null}
          <div className='dsm-skills-grid'>
            {bound.map((item) => (
              <SkillCard
                key={item.skillId}
                item={item}
                meta={findInstalledSkill(catalog, item.skillId)}
                busy={busySkillId === item.skillId}
                onToggle={() => void toggleSkill(item)}
                onRemove={() => void removeSkill(item)}
              />
            ))}
            {available && addableCount > 0 ? (
              <button type='button' className='dsm-skills-add-tile' onClick={openPicker} disabled={busy}>
                <span className='dsm-skills-add-plus' aria-hidden='true'>＋</span>
                <span className='dsm-skills-add-copy'>
                  <strong>添加技能</strong>
                  <em>还有 {addableCount} 个可添加</em>
                </span>
              </button>
            ) : null}
          </div>
        </>
      )}

      {pickerOpen && bundle !== null ? (
        <SkillPicker
          query={query}
          bound={bundle.items}
          catalog={bundle.catalog.items}
          available={bundle.catalog.available}
          busy={busy}
          onQuery={setQuery}
          onPick={(skill) => void bindSkill(skill)}
          onClose={() => setPickerOpen(false)}
        />
      ) : null}
    </div>
  )
}
