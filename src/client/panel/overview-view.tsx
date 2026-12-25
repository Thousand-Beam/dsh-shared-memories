/**
 * dsh-shared-memories — 全局总览视图（client/panel/overview-view.tsx）
 * ---------------------------------------------------------------------------
 * 用户画像卡（按工作区保存、跨 Agent 共享）+ 各 Agent 的人格与记忆规模。
 */

import { useEffect, useState, type ReactNode } from 'react'
import type { UserProfileDto } from '../../shared/console-api.js'
import { api } from '../api.js'
import { useConsole, useStore } from '../state.js'
import { phaseLabel, traitLabel } from '../i18n.js'
import { shortCode, workspaceLabel } from '../format.js'
import { EmptyState, Tag } from '../ui.js'

/* ── 全局总览 ─────────────────────────────────────────────────────────── */

/**
 * 用户画像：这是"新会话失忆"的正面修复。
 * 它按工作区存、跨 Agent 共享，所以这块 UI 不跟随 Agent 切换。
 * 没有它，模型就只能从 README 署名、设备名里猜一个名字——上一版猜出来的就是仓库作者名。
 */
function UserProfileCard(): ReactNode {
  const store = useStore()
  const [profile, setProfile] = useState<UserProfileDto | null>(null)
  // 界面上只有一个输入框：个人助手的场景里区分「真名」和「昵称」是多余的。
  // 保存时同时写 display_name 与 preferred_address，读取侧仍按"称呼优先"取值。
  const [address, setAddress] = useState('')
  const [notes, setNotes] = useState('')
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let alive = true
    void api
      .userProfile()
      .then((loaded) => {
        if (!alive) return
        setProfile(loaded)
        // 老数据里两个字段可能不同：以 address（preferredAddress 优先）为准回填。
        setAddress(loaded.address)
        setNotes(loaded.notes)
      })
      .catch(() => {
        if (alive) setFailed(true)
      })
    return () => {
      alive = false
    }
  }, [])

  const save = async (): Promise<void> => {
    setBusy(true)
    try {
      // 一个输入框，两个字段：主机侧也会做互补，这里显式写全，
      // 让"只传了一个"的旧客户端同样能存出完整画像。
      const saved = await api.saveUserProfile({
        displayName: address,
        preferredAddress: address,
        notes,
      })
      setProfile(saved)
      setAddress(saved.address)
      setNotes(saved.notes)
      store.toast('ok', saved.address === '' ? '画像已清空' : `已记住：${saved.address}`)
    } catch (cause) {
      store.toast('error', cause instanceof Error ? cause.message : '保存失败')
    } finally {
      setBusy(false)
    }
  }

  const empty = profile !== null && profile.address === '' && profile.notes === ''

  return (
    <div className='dsm-card dsm-card--flat'>
      <div className='dsm-row dsm-row--wrap' style={{ gap: 8 }}>
        <span className='dsm-h3'>用户画像</span>
        <Tag tone={empty ? 'idle' : 'ok'} title='按工作区保存，跨 Agent 共享'>
          {empty ? '未记录' : `已记住 · ${profile?.address ?? ''}`}
        </Tag>
        <span className='dsm-spacer' />
        <span className='dsm-caption'>换会话、换 Agent 都会带上它</span>
      </div>

      {failed ? (
        <div className='dsm-caption' style={{ marginTop: 8 }}>
          读取画像失败，宿主可能还没升级到这一版路由。
        </div>
      ) : (
        <>
          <div className='dsm-form-grid' style={{ marginTop: 10 }}>
            <div className='dsm-field' style={{ gridColumn: '1 / -1' }}>
              <span className='dsm-caption'>怎么称呼我</span>
              <input
                className='dsm-input'
                value={address}
                placeholder='比如 吃白饭的用户'
                onChange={(event) => setAddress(event.target.value)}
              />
            </div>
            <div className='dsm-field' style={{ gridColumn: '1 / -1' }}>
              <span className='dsm-caption'>备注（会写进发给模型的提示里）</span>
              <input
                className='dsm-input'
                value={notes}
                placeholder='比如 偏好简体中文，回答要短'
                onChange={(event) => setNotes(event.target.value)}
              />
            </div>
          </div>
          <div className='dsm-row' style={{ marginTop: 10, gap: 8 }}>
            <button type='button' className='dsm-btn dsm-btn--primary dsm-btn--sm' onClick={() => void save()} disabled={busy}>
              {busy ? '保存中…' : '保存画像'}
            </button>
            <span className='dsm-caption'>
              留空保存等于删掉：没记录时提示会明确要求模型「不要猜」，需要时直接问你。
            </span>
          </div>
        </>
      )}
    </div>
  )
}

export function OverviewView(): ReactNode {
  const store = useStore()
  const state = useConsole((snapshot) => snapshot)

  return (
    <div className='dsm-page'>
      <div className='dsm-card dsm-card--flat'>
        <div className='dsm-row dsm-row--wrap' style={{ gap: 10 }}>
          <span className='dsm-h2'>全局总览</span>
          <Tag tone='outline'>{state.agents.length} 个 Agent</Tag>
          <Tag tone={state.allowGlobalSearch ? 'ok' : 'idle'}>
            {state.allowGlobalSearch ? '允许跨 Agent 检索' : '跨 Agent 检索已关闭'}
          </Tag>
          <span className='dsm-spacer' />
          <span className='dsm-caption'>{phaseLabel(state.phase)}</span>
        </div>
        <span className='dsm-caption'>看每个 Agent 的人格、记忆规模与跨会话共享</span>
      </div>

      {state.agents.length === 0 ? (
        <EmptyState icon='👥' title='还没有 Agent' hint='宿主侧创建 Agent 之后，这里会列出它的人格档案与记忆规模。' />
      ) : (
        <div className='dsm-stack'>
          <UserProfileCard />
          {state.agents.map((agent) => {
            const traits = Object.entries(agent.traits).slice(0, 6)
            // 标题只说人话，代号只在后面出现一次：`未命名会话 · #2b81` + `#2b81` 太吵。
            const title = (agent.name ?? '').trim() !== '' ? (agent.name ?? '').trim() : '未命名会话'
            return (
              <article className='dsm-card' key={agent.agentId}>
                <div className='dsm-card-head'>
                  <span className='dsm-avatar' aria-hidden='true'>
                    {title.slice(0, 1)}
                  </span>
                  <span className='dsm-card-title' title={agent.agentId}>
                    {title}
                  </span>
                  <span className='dsm-caption dsm-mono'>#{shortCode(agent.agentId)}</span>
                  {agent.agentId === state.activeAgentId ? <Tag tone='accent'>当前</Tag> : null}
                  {/* 会话数 > 1 说明这个"人"已经被好几个会话共用：这是修好失忆的可见证据。 */}
                  {typeof agent.sessionCount === 'number' && agent.sessionCount > 1 ? (
                    <Tag tone='outline' title={`${agent.sessionCount} 个会话共用这一份人格与记忆`}>
                      {agent.sessionCount} 个会话
                    </Tag>
                  ) : null}
                  {/* 只显示数量：技能清单跨 Agent 不给看，但"他挂了几个"是排障必需。 */}
                  {typeof agent.skillCount === 'number' && agent.skillCount > 0 ? (
                    <Tag tone='ok' title='当前工作区下已启用的技能数'>
                      技能 {agent.skillCount}
                    </Tag>
                  ) : null}
                  <span className='dsm-spacer' />
                  <span className='dsm-caption' title={agent.workspaceId}>
                    {workspaceLabel(agent.workspaceId)}
                  </span>
                </div>

                {/* 没数据就整行不渲染：一句「还没有性格倾向数据」×N 张卡 = 一屏废话。 */}
                {traits.length === 0 ? null : (
                  <div className='dsm-row dsm-row--wrap' style={{ gap: 6, marginTop: 10 }}>
                    {traits.map(([key, value]) => (
                      <Tag key={key} tone='idle' title={`${traitLabel(key)} ${value.toFixed(2)}`}>
                        {traitLabel(key)} <span className='dsm-num'>{value.toFixed(2)}</span>
                      </Tag>
                    ))}
                  </div>
                )}

                <div className='dsm-card-foot'>
                  {agent.agentId === state.activeAgentId ? (
                    <span className='dsm-caption'>记忆 {state.memories.length} 条</span>
                  ) : (
                    <button
                      type='button'
                      className='dsm-btn dsm-btn--sm dsm-btn--ghost'
                      style={{ height: 22, padding: '0 6px' }}
                      onClick={() => store.setActiveAgent(agent.agentId)}
                    >
                      切换到这个 Agent
                    </button>
                  )}
                  <span className='dsm-spacer' />
                  {traits.length === 0 ? <span className='dsm-caption'>暂无特质</span> : null}
                </div>
              </article>
            )
          })}
        </div>
      )}

      <div className='dsm-card dsm-card--flat'>
        <div className='dsm-row' style={{ gap: 10 }}>
          <span className='dsm-h3'>恢复相位</span>
          <span className='dsm-spacer' />
          <span className='dsm-caption'>{phaseLabel(state.phase)}</span>
        </div>
        {state.phaseDetail === '' ? null : <div className='dsm-caption' style={{ marginTop: 4 }}>{state.phaseDetail}</div>}
      </div>
    </div>
  )
}
