/**
 * dsh-shared-memories — 顶栏 Agent 切换器（client/panel/agent-switcher.tsx）
 * ---------------------------------------------------------------------------
 * 菜单通过 Portal 挂到 document.body，用按钮实测坐标定位，避免被面板滚动容器裁剪。
 */

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { AgentSummary } from '../../shared/console-api.js'
import { agentLabel, shortCode } from '../format.js'
import { ChevronIcon } from '../ui.js'

/* ── Agent 切换 ───────────────────────────────────────────────────────── */

/**
 * 下拉菜单必须挂到 `document.body`。
 *
 * 为什么绝对定位怎么调都不行：面板内部到处都是 `overflow: hidden` / `auto`
 * 的滚动容器，顶部 header 还带 `backdrop-filter`（自成层叠上下文）。
 * 只要菜单是这些元素的后代，z-index 写得再大也只在自己那一层里比大小，
 * 出了这一层照样被后面的内容区盖住 —— 这是层叠上下文，不是 z-index 不够。
 *
 * 所以改成 Portal + `position: fixed` + 按钮实测坐标：菜单不再属于任何
 * 祖先的裁剪盒，只剩全局一个 z-index（1000）要管。窗口缩放/滚动时重算坐标。
 */
export function AgentSwitcher(props: {
  agents: AgentSummary[]
  activeAgentId: string
  onPick: (agentId: string) => void
}): ReactNode {
  const [open, setOpen] = useState(false)
  const [anchor, setAnchor] = useState<{ top: number; left: number; minWidth: number } | null>(null)
  const buttonRef = useRef<HTMLButtonElement | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)

  const active = props.agents.find((agent) => agent.agentId === props.activeAgentId)
  const label = active === undefined ? '未选择 Agent' : agentLabel(active)

  const measure = useMemo(
    () => (): void => {
      const el = buttonRef.current
      if (el === null) return
      const rect = el.getBoundingClientRect()
      const MENU_MAX = 320
      const GUTTER = 12
      const width = Math.min(MENU_MAX, Math.max(220, rect.width))
      // 右边放不下就朝左对齐，保证永远不出窗口。
      const left = Math.max(GUTTER, Math.min(rect.left, window.innerWidth - width - GUTTER))
      setAnchor({ top: Math.round(rect.bottom + 6), left: Math.round(left), minWidth: Math.round(width) })
    },
    [],
  )

  useEffect(() => {
    if (!open) {
      setAnchor(null)
      return
    }
    measure()
    const onDown = (event: MouseEvent): void => {
      const target = event.target
      if (!(target instanceof Node)) return
      // 菜单在 body 上，不再是按钮的兄弟节点，判定要连着两棵树一起看。
      if (buttonRef.current !== null && buttonRef.current.contains(target)) return
      if (menuRef.current !== null && menuRef.current.contains(target)) return
      setOpen(false)
    }
    // Esc 关菜单：键盘用户不该被一个只能用鼠标关的浮层困住。
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setOpen(false)
    }
    const onScroll = (): void => measure()
    window.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey)
    window.addEventListener('resize', onScroll)
    // capture 阶段收滚动：面板内滚动容器不会冒泡到 window。
    window.addEventListener('scroll', onScroll, true)
    return () => {
      window.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('resize', onScroll)
      window.removeEventListener('scroll', onScroll, true)
    }
  }, [open, measure])

  const menu =
    open && anchor !== null
      ? createPortal(
          <div
            ref={menuRef}
            className='dsm-menu dsm-menu--portal'
            data-dsm-menu='true'
            role='menu'
            style={{ top: anchor.top, left: anchor.left, minWidth: anchor.minWidth }}
          >
            {props.agents.length === 0 ? (
              <div className='dsm-menu-empty'>还没有注册任何 Agent</div>
            ) : (
              props.agents.map((agent) => {
                // 名字缺失时说「未命名会话」，代号只留一份在右侧，别同一行写两遍。
                const named = (agent.name ?? '').trim()
                const shortName = named !== '' ? named : '未命名会话'
                return (
                  <button
                    key={agent.agentId}
                    type='button'
                    role='menuitem'
                    className='dsm-menu-item'
                    data-active={agent.agentId === props.activeAgentId}
                    title={agent.agentId}
                    onClick={() => {
                      setOpen(false)
                      props.onPick(agent.agentId)
                    }}
                  >
                    <span className='dsm-avatar' aria-hidden='true'>
                      {shortName.slice(0, 1)}
                    </span>
                    <span className='dsm-menu-name'>{shortName}</span>
                    <span className='dsm-menu-meta'>{`#${shortCode(agent.agentId)}`}</span>
                  </button>
                )
              })
            )}
          </div>,
          document.body,
        )
      : null

  return (
    <div className='dsm-menu-wrap'>
      <button
        ref={buttonRef}
        type='button'
        className='dsm-agent-btn'
        aria-haspopup='menu'
        aria-expanded={open}
        title={active === undefined ? undefined : `${agentLabel(active)}（完整 id：${active.agentId}）`}
        onClick={() => setOpen((value) => !value)}
      >
        <span className='dsm-avatar' aria-hidden='true'>
          {label.slice(0, 1)}
        </span>
        <span style={{ maxWidth: 140, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {label}
        </span>
        <ChevronIcon open={open} />
      </button>
      {menu}
    </div>
  )
}
