/**
 * dsh-shared-memories — 设置（client/settings.tsx）
 * ---------------------------------------------------------------------------
 * 只做四件事，别的都不放：快照间隔、保留数量、整理间隔、全局检索开关。
 * 这四项的共同点是「宿主每次用的时候重新读 config」，所以改完立刻生效；
 * 需要重建组件才生效的阈值类配置故意没放——那种开关只会变成"保存了但没反应"。
 *
 * 草稿态：改完不立刻提交，离开分区即丢弃。保存后按服务端返回的生效值覆盖草稿，
 * 而不是照抄本地输入：真值以宿主为准（例如它把 30.7 截成 30）。
 *
 * 数值草稿存**字符串**：`Number('') === 0`，存数字的话用户清空输入框会被回填成 0，
 * 保存必被服务端拒；字符串可以留住"空"这个中间态，保存时再判。
 */

import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { api } from './api.js'
import { useStore } from './state.js'
import { Tag } from './ui.js'

interface SpecDto {
  key: string
  kind: 'int' | 'bool'
  min?: number
  max?: number
  label: string
  hint: string
}

interface SettingsDto {
  values: Record<string, number | boolean>
  baseline: Record<string, number | boolean>
  overridden: string[]
  specs: SpecDto[]
}

/** 把生效值同步进 store，免得侧栏/徽标还显示 bootstrap 时的旧数。 */
function badgePatch(next: SettingsDto): { snapshotKeep: number; allowGlobalSearch: boolean } {
  const keep = next.values['snapshot.keep'] ?? next.baseline['snapshot.keep'] ?? 5
  const global =
    next.values['isolation.allowGlobalSearch'] ?? next.baseline['isolation.allowGlobalSearch'] ?? false
  return { snapshotKeep: Number(keep), allowGlobalSearch: global === true }
}

/** 布尔直接存 boolean；整数存输入框里的原文。 */
type Draft = Record<string, string | boolean>

function draftOf(payload: SettingsDto, previous?: Draft): Draft {
  const next: Draft = { ...(previous ?? {}) }
  for (const spec of payload.specs) {
    const value = payload.values[spec.key]
    if (value === undefined) continue
    next[spec.key] = spec.kind === 'bool' ? value === true : String(value)
  }
  return next
}

/** 草稿里这一项改成什么样了：`undefined` 表示不是合法值。 */
function parseDraft(spec: SpecDto, raw: string | boolean | undefined): number | boolean | undefined {
  if (spec.kind === 'bool') return raw === true
  const text = typeof raw === 'string' ? raw.trim() : ''
  if (text === '') return undefined
  const value = Number(text)
  if (!Number.isFinite(value)) return undefined
  const int = Math.trunc(value)
  if (spec.min !== undefined && int < spec.min) return undefined
  if (spec.max !== undefined && int > spec.max) return undefined
  return int
}

export function SettingsView(): ReactNode {
  const store = useStore()
  const [payload, setPayload] = useState<SettingsDto | null>(null)
  const [draft, setDraft] = useState<Draft>({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let alive = true
    api
      .settings()
      .then((next) => {
        if (!alive) return
        setPayload(next)
        setDraft((prev) => draftOf(next, prev))
      })
      .catch((cause: unknown) => {
        if (!alive) return
        setError(cause instanceof Error ? cause.message : '读取设置失败')
      })
    return () => {
      alive = false
    }
  }, [])

  const changed = useMemo(() => {
    if (!payload) return [] as string[]
    return payload.specs
      .map((spec) => spec.key)
      .filter((key) => {
        const spec = payload.specs.find((item) => item.key === key)
        if (!spec) return false
        const current = payload.values[key]
        return spec.kind === 'bool'
          ? (draft[key] === true) !== (current === true)
          : String(draft[key] ?? '') !== String(current ?? '')
      })
  }, [draft, payload])

  if (error) {
    return (
      <div className='dsm-page'>
        <div className='dsm-card dsm-card--flat'>
          <div className='dsm-h2'>设置</div>
          <p className='dsm-muted'>{error}</p>
        </div>
      </div>
    )
  }

  if (!payload) {
    return (
      <div className='dsm-page'>
        <div className='dsm-card dsm-card--flat'>
          <div className='dsm-h2'>设置</div>
          <p className='dsm-muted'>正在读取…</p>
        </div>
      </div>
    )
  }

  const save = async (): Promise<void> => {
    if (changed.length === 0) return
    // 只发改过的键：全部发一遍会把「恢复默认」的语义冲掉（没改的键不该被写进覆盖层）。
    const patch: Record<string, number | boolean> = {}
    for (const key of changed) {
      const spec = payload.specs.find((item) => item.key === key)
      if (!spec) continue
      const value = parseDraft(spec, draft[key])
      if (value === undefined) {
        store.toast('error', `${spec.label} 需要 ${spec.min ?? 0} 到 ${spec.max ?? '∞'} 之间的整数`)
        return
      }
      patch[key] = value
    }
    setBusy(true)
    try {
      const next = await api.saveSettings(patch)
      setPayload(next)
      // 只把服务端回来的这几项合并进草稿：整锅覆盖会把用户还没保存的其它输入静默丢掉。
      setDraft((prev) => draftOf(next, prev))
      store.patch(badgePatch(next))
      store.toast('ok', '已保存，本次运行立即生效')
    } catch (cause) {
      store.toast('error', cause instanceof Error ? cause.message : '保存失败')
    } finally {
      setBusy(false)
    }
  }

  const reset = async (key: string): Promise<void> => {
    setBusy(true)
    try {
      const next = await api.saveSettings({ [key]: null })
      setPayload(next)
      setDraft((prev) => draftOf(next, prev))
      store.patch(badgePatch(next))
      store.toast('ok', '已恢复为配置文件里的值')
    } catch (cause) {
      store.toast('error', cause instanceof Error ? cause.message : '恢复默认失败')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className='dsm-page'>
      <div className='dsm-card dsm-card--flat'>
        <div className='dsm-card-head'>
          <span className='dsm-h2'>设置</span>
          <span className='dsm-spacer' />
          <button
            type='button'
            className='dsm-btn dsm-btn--primary'
            disabled={busy || changed.length === 0}
            onClick={() => void save()}
          >
            {changed.length === 0 ? '已是最新' : `保存 ${changed.length} 项`}
          </button>
        </div>
        <p className='dsm-muted' style={{ margin: '2px 0 10px' }}>
          这些值保存在数据根下的 settings-overrides.json，重启后仍然生效；配置文件里的原始值不会被改动。
        </p>

        <div className='dsm-settings'>
          {payload.specs.map((spec) => {
            const overridden = payload.overridden.includes(spec.key)
            const value = draft[spec.key]
            return (
              <div className='dsm-settings-row' key={spec.key}>
                <div className='dsm-settings-text'>
                  <div className='dsm-settings-label'>
                    {spec.label}
                    {overridden ? <Tag tone='accent'>已覆盖</Tag> : null}
                  </div>
                  <div className='dsm-settings-hint'>{spec.hint}</div>
                  <div className='dsm-settings-default'>
                    配置文件默认：{String(payload.baseline[spec.key])}
                  </div>
                </div>
                <div className='dsm-settings-control'>
                  {spec.kind === 'bool' ? (
                    <label className='dsm-switch'>
                      <input
                        type='checkbox'
                        checked={value === true}
                        disabled={busy}
                        aria-label={spec.label}
                        onChange={(event) =>
                          setDraft((prev) => ({ ...prev, [spec.key]: event.target.checked }))
                        }
                      />
                      <span className='dsm-switch-track' aria-hidden='true'>
                        <span className='dsm-switch-thumb' />
                      </span>
                      <span className='dsm-switch-text'>{value === true ? '开' : '关'}</span>
                    </label>
                  ) : (
                    <input
                      className='dsm-input dsm-input--num'
                      type='number'
                      value={typeof value === 'string' ? value : ''}
                      min={spec.min}
                      max={spec.max}
                      disabled={busy}
                      onChange={(event) =>
                        setDraft((prev) => ({ ...prev, [spec.key]: event.target.value }))
                      }
                      aria-label={spec.label}
                    />
                  )}
                  {overridden ? (
                    <button
                      type='button'
                      className='dsm-btn dsm-btn--ghost dsm-btn--sm'
                      disabled={busy}
                      onClick={() => void reset(spec.key)}
                    >
                      恢复默认
                    </button>
                  ) : null}
                </div>
              </div>
            )
          })}
        </div>
      </div>

      <div className='dsm-card dsm-card--flat'>
        <div className='dsm-h2'>这些不在这里改</div>
        <p className='dsm-muted' style={{ margin: '2px 0 10px' }}>
          数据根、远端仓库、分支、设备 ID 决定「这份记忆是谁的、往哪里同步」，改错会让两台机器互相覆盖。
          要改请直接编辑插件配置文件 dsh-shared-memories.yml，然后重启 DSH。
        </p>
        <div className='dsm-settings'>
          <div className='dsm-settings-row'>
            <div className='dsm-settings-text'>
              <div className='dsm-settings-label'>数据根 / 远端 / 设备</div>
              <div className='dsm-settings-hint'>
                见面板顶部的连接状态与 doctor 报告；诊断信息在「全局总览」里。
              </div>
            </div>
            <div className='dsm-settings-control'>
              <Tag tone='idle'>只读</Tag>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
