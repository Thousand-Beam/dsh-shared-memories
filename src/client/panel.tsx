/**
 * dsh-shared-memories — 控制台装配（client/panel.tsx）
 * ---------------------------------------------------------------------------
 * 这是整个 UI 的壳：侧栏导航 + 顶栏（Agent 切换 / 测试连接 / 手动保存）+ 内容区。
 *
 * 三个必须守住的行为（上一版踩过）：
 *   ① `createPanel()` 只调用一次，store 跟着 root 一起活；每次 render 新建 store
 *      会让切 Agent、筛选、toast 全部失忆；
 *   ② bootstrap 失败时必须**同时**把 status 和 phase 都打到 degraded，
 *      只改 status 的话 `booting` 仍为真，骨架屏会永远盖住错误横幅；
 *   ③ 相位没走完（非 ready/degraded）时按 1.5s 轮询一次 bootstrap，
 *      恢复链路是后台推进的，前端不会收到推送。
 */

import { createElement, useEffect, useState, type ReactNode } from 'react'
import { api } from './api.js'
import { ConsoleContext, ConsoleStore, useConsole, useStore } from './state.js'
import { installConsoleStyles } from './styles.js'
import { phaseLabel } from './i18n.js'
import { shortCode, shortId, workspaceLabel } from './format.js'
import { HistoryView } from './history.js'
import { MemoryView } from './memory-list.js'
import { RulesView } from './rules.js'
import { SkillsView } from './skills/skills-view.js'
import { SettingsView } from './settings.js'
import { MemoryToolbar } from './session-tools.js'
import { CardSkeleton, PhaseBanner, StatusDot, Toast } from './ui.js'
import { NAV, NavGlyph } from './panel/nav.js'
import { AgentSwitcher } from './panel/agent-switcher.js'
import { QuarantineView } from './panel/quarantine-view.js'
import { OverviewView } from './panel/overview-view.js'
import { PanelBooting } from './panel/panel-booting.js'

/* ── 装配 ─────────────────────────────────────────────────────────────── */

export function createPanel(shared?: ConsoleStore): { root: ReactNode; store: ConsoleStore } {
  // 样式在装配期就注入：宿主可能在骨架屏阶段就把面板挂上来，
  // 晚一步注入就会先闪一下无样式裸排版。
  installConsoleStyles()
  // store 可以外部传入：菜单行/浮层挂在面板之外（`shell.overlay`），
  // 拿不到 ConsoleContext，只能共用同一个实例才看得到同一份进度与 toast。
  const store = shared ?? new ConsoleStore()
  const root = createElement(
    ConsoleContext.Provider,
    { value: store },
    createElement(Panel),
  )
  return { root, store }
}

/* ── 壳 ───────────────────────────────────────────────────────────────── */

function Panel(): ReactNode {
  const store = useStore()
  const state = useConsole((snapshot) => snapshot)
  const [busy, setBusy] = useState<'save' | 'doctor' | null>(null)

  const booting =
    state.status === 'loading' ||
    (state.agents.length === 0 && state.phase !== 'ready' && state.phase !== 'degraded')

  const load = async (): Promise<void> => {
    try {
      const boot = await api.bootstrap()
      store.patch({
        status: 'ready',
        phase: boot.phase,
        phaseDetail: boot.phaseDetail,
        agents: boot.agents,
        activeAgentId: boot.activeAgentId,
        snapshotKeep: boot.snapshotKeep,
        allowGlobalSearch: boot.allowGlobalSearch,
        workspaceId: boot.workspaceId,
        deviceId: boot.deviceId,
        error: null,
      })
    } catch (cause) {
      store.patch({
        status: 'degraded',
        phase: 'degraded',
        phaseDetail: cause instanceof Error ? cause.message : String(cause),
        error: cause instanceof Error ? cause.message : String(cause),
      })
    }
  }

  // 首次挂载：拉 bootstrap。
  useEffect(() => {
    void load()
  }, [])

  // 相位未收敛：轮询。ready/degraded 之后自动停。
  useEffect(() => {
    if (state.phase === 'ready' || state.phase === 'degraded') return
    const timer = window.setInterval(() => {
      void load()
    }, 1500)
    return () => window.clearInterval(timer)
  }, [state.phase])

  // 切 Agent：三份数据一起拉，避免出现"卡片是 A 的、时间轴是 B 的"。
  // 切 Agent 时 state.ts 把 status 置成 loading；无论成败都必须在这里复位回 ready，
  // 否则骨架屏永远挂着（P1：status:'loading' 无复位路径，只能刷新）。
  useEffect(() => {
    const agentId = state.activeAgentId
    if (agentId === '') return
    let cancelled = false
    void (async () => {
      try {
        const [memories, snapshots, quarantine] = await Promise.all([
          api.memories({ agentId, global: state.filters.global }),
          api.snapshots(agentId),
          api.quarantine(agentId),
        ])
        if (!cancelled) store.patch({ memories, snapshots, quarantine, status: 'ready' })
      } catch (cause) {
        if (!cancelled) {
          // 数据没拉到也要退出骨架屏：宁可显示空列表 + 红条，也不能永久 loading。
          store.patch({ status: 'ready' })
          store.toast('error', cause instanceof Error ? cause.message : '载入该 Agent 的数据失败')
        }
      }
    })()
    return () => {
      cancelled = true
    }
  }, [state.activeAgentId])

  /**
   * 边聊边记的实时回填：面板开着的时候，记忆会在**对话过程中**自动长出来。
   *
   * 之前只有切 Agent 才拉一次数据，于是用户聊完三句回来看，仍然写着
   * "这个 Agent 还没有任何记忆" —— 不是没记住，是面板根本没再问过。
   * 这里 5 秒对比一次条数/首条 id，变了才 patch，避免无意义的整树重渲染。
   */
  useEffect(() => {
    const agentId = state.activeAgentId
    if (agentId === '') return
    const timer = window.setInterval(() => {
      if (document.visibilityState !== 'visible') return
      void (async () => {
        try {
          const [memories, snapshots] = await Promise.all([
            api.memories({ agentId, global: store.getState().filters.global }),
            api.snapshots(agentId),
          ])
          const current = store.getState()
          const changed =
            memories.length !== current.memories.length ||
            memories[0]?.entityId !== current.memories[0]?.entityId ||
            snapshots.length !== current.snapshots.length
          if (changed) store.patch({ memories, snapshots })
        } catch {
          /* 后端重启中：下一轮再试，不要在面板上刷红条 */
        }
      })()
    }, 5000)
    return () => window.clearInterval(timer)
  }, [state.activeAgentId, store])

  const saveNow = async (): Promise<void> => {
    setBusy('save')
    try {
      const snapshot = await api.saveNow()
      store.toast('ok', snapshot.snapshotId ? `已保存新快照（${shortId(snapshot.snapshotId)}）` : '已保存新快照')
      const [snapshots, memories] = await Promise.all([
        api.snapshots(state.activeAgentId),
        api.memories({ agentId: state.activeAgentId, global: state.filters.global }),
      ])
      store.patch({ snapshots, memories })
    } catch (cause) {
      store.toast('error', cause instanceof Error ? cause.message : '手动保存失败')
    } finally {
      setBusy(null)
    }
  }

  const doctor = async (): Promise<void> => {
    setBusy('doctor')
    try {
      const report = await api.doctor()
      const { ok, warn, error } = report.summary
      store.toast(error > 0 ? 'error' : 'ok', `自检完成：${ok} 通过 / ${warn} 注意 / ${error} 错误`)
      for (const f of report.findings) {
        if (f.severity === 'error') store.toast('error', `${f.title}：${f.detail}`)
      }
      if (error === 0 && warn > 0) {
        const firstWarn = report.findings.find((f) => f.severity === 'warn')
        if (firstWarn) store.toast('ok', `提示：${firstWarn.title}（${firstWarn.detail}）`)
      }
    } catch (cause) {
      store.toast('error', cause instanceof Error ? cause.message : '自检失败')
    } finally {
      setBusy(null)
    }
  }

  if (booting) {
    return <PanelBooting phase={state.phase} phaseDetail={state.phaseDetail} />
  }

  return (
    <div className='dsm-root'>
      <aside className='dsm-sidebar'>
        <div className='dsm-brand'>
          <div className='dsm-brand-title'>
            <span className='dsm-brand-mark' aria-hidden='true'>
              ☁
            </span>
            共享记忆
          </div>
          <div className='dsm-brand-sub'>跨 Agent 的长期记忆底座</div>
        </div>

        <nav className='dsm-stack' style={{ gap: 4 }}>
          {NAV.map((item) => (
            <button
              key={item.key}
              type='button'
              className='dsm-nav'
              data-active={state.view === item.key}
              onClick={() => store.setView(item.key)}
              title={item.hint}
              aria-current={state.view === item.key ? 'page' : undefined}
            >
              <span className='dsm-nav-icon' aria-hidden='true'>
                <NavGlyph kind={item.key} />
              </span>
              <span className='dsm-nav-text'>{item.label}</span>
            </button>
          ))}
        </nav>

        <div className='dsm-sidebar-foot'>
          <div className='dsm-truncate' title={state.workspaceId === '' ? '尚未挂到具体目录' : state.workspaceId}>
            {workspaceLabel(state.workspaceId)}
          </div>
          <div className='dsm-truncate' title={state.deviceId}>
            本机 {state.deviceId === '' ? '—' : shortCode(state.deviceId, 6)}
          </div>
          <div>
            快照保留 {state.snapshotKeep} 个
          </div>
        </div>
      </aside>

      <div className='dsm-main'>
        <header className='dsm-header'>
          <AgentSwitcher agents={state.agents} activeAgentId={state.activeAgentId} onPick={(id) => store.setActiveAgent(id)} />
          <span className='dsm-spacer' />
          <span className='dsm-caption' title={`当前记忆引擎状态。${state.phaseDetail ?? ''}`}>
            <StatusDot tone={state.phase === 'ready' ? 'ok' : state.phase === 'degraded' ? 'danger' : 'warn'} />
            <span style={{ marginLeft: 6 }}>{phaseLabel(state.phase)}</span>
          </span>
          <button
            type='button'
            className='dsm-btn dsm-btn--sm dsm-btn--primary'
            onClick={() => void saveNow()}
            disabled={busy !== null}
            title='立即把当前记忆打成一个新快照（不等自动触发）'
          >
            {busy === 'save' ? '保存中…' : '手动保存'}
          </button>
          <button
            type='button'
            className='dsm-btn dsm-btn--sm dsm-btn--ghost'
            onClick={() => void doctor()}
            disabled={busy !== null}
            title='检查 Node/本机副本快照完整性/权限/时钟，定位插件损坏或恢复问题'
          >
            {busy === 'doctor' ? '自检中…' : '自检'}
          </button>
        </header>

        <div className='dsm-nav-inline'>
          {NAV.map((item) => (
            <button
              key={item.key}
              type='button'
              className='dsm-pill'
              data-active={state.view === item.key}
              title={item.hint}
              aria-current={state.view === item.key ? 'page' : undefined}
              onClick={() => store.setView(item.key)}
            >
              {item.label}
            </button>
          ))}
        </div>

        <PhaseBanner
          phase={state.phase}
          detail={state.phaseDetail}
          onRetry={() => {
            store.patch({ status: 'loading', phase: 'cold', phaseDetail: '' })
            void (async () => {
              try {
                await api.retryRestore()
              } catch {
                // 失败原因由随后 load() 读到的 phase/phaseDetail 呈现，这里不重复弹错。
              }
              await load()
            })()
          }}
        />

        <div className='dsm-content'>
          {/* 记忆工具条：只剩"深度重读"与提炼进度。
              无痕**不在这里**——它是新建会话时的二选一（见 session-menu.tsx），
              事后补救的开关既误导人（以为已经无痕），又会漏掉开聊前的几句话。 */}
          <MemoryToolbar />
          {state.view === 'memory' ? <MemoryView /> : null}
          {state.view === 'snapshots' ? <HistoryView /> : null}
          {state.view === 'rules' ? <RulesView /> : null}
          {state.view === 'skills' ? <SkillsView /> : null}
          {state.view === 'quarantine' ? <QuarantineView /> : null}
          {state.view === 'overview' ? <OverviewView /> : null}
          {state.view === 'settings' ? <SettingsView /> : null}
        </div>
      </div>

      {state.toast === null ? null : <Toast kind={state.toast.kind} message={state.toast.message} />}
    </div>
  )
}

/* ── 首屏骨架（booting 之外的兜底） ───────────────────────────────────── */

export function PanelSkeleton(): ReactNode {
  return (
    <div className='dsm-root'>
      <div className='dsm-main'>
        <div className='dsm-content'>
          <div className='dsm-page'>
            <CardSkeleton rows={3} />
            <CardSkeleton rows={4} />
          </div>
        </div>
      </div>
    </div>
  )
}
