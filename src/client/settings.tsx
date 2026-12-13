/**
 * dsh-shared-memories — 设置（client/settings.tsx）
 * ---------------------------------------------------------------------------
 * 只做四件事，别的都不放：快照间隔、保留数量、整理间隔、全局检索开关。
 * 这四项的共同点是「宿主每次用的时候重新读 config」，所以改完立刻生效；
 * 需要重建组件才生效的阈值类配置故意没放——那种开关只会变成"保存了但没反应"。
 *
 * 草稿态：改完不立刻提交，离开分区即丢弃。保存后按服务端返回的生效值覆盖草稿，
 * 而不是照抄本地输入：真值以宿主为准（例如它把 30.7 截成 30）。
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

type Draft = Record<string, number | boolean>

function draftOf(payload: SettingsDto): Draft {
  const next: Draft = {}
  for (const spec of payload.specs) {
    const value = payload.values[spec.key]
    if (value !== undefined) next[spec.key] = value
  }
  return next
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
        setDraft(draftOf(next))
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
      .filter((key) => draft[key] !== payload.values[key])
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
    setBusy(true)
    // 只发改过的键：全部发一遍会把「恢复默认」的语义冲掉（没改的键不该被写进覆盖层）。
    const patch: Record<string, number | boolean> = {}
    for (const key of changed) {
      const value = draft[key]
      if (value !== undefined) patch[key] = value
    }
    try {
      const next = await api.saveSettings(patch)
      setPayload(next)
      setDraft(draftOf(next))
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
      setDraft(draftOf(next))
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
                        onChange={(event) => setDraft({ ...draft, [spec.key]: event.target.checked })}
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
                      value={String(value)}
                      min={spec.min}
                      max={spec.max}
                      disabled={busy}
                      onChange={(event) => {
                        const parsed = Number(event.target.value)
                        setDraft({ ...draft, [spec.key]: Number.isFinite(parsed) ? parsed : 0 })
                      }}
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
