/**
 * dsh-shared-memories — 面板导航项与线稿图标（client/panel/nav.tsx）
 * ---------------------------------------------------------------------------
 * 侧栏与窄屏导航共用的 NAV 清单，以及七个 16×16 的线稿图标。
 */

import { createElement, type ReactNode } from 'react'
import type { ViewKey } from '../state.js'

export type NavItem = { key: ViewKey; label: string; hint: string }

export const NAV: ReadonlyArray<NavItem> = [
  { key: 'memory', label: '记忆总览', hint: '查看、搜索与筛选这个 Agent 记住的事' },
  { key: 'snapshots', label: '快照时间轴', hint: '找回旧版本、钉住不想被清理的存档' },
  { key: 'rules', label: '规则与人格', hint: '编辑人格，把踩坑逐级升格成规则' },
  { key: 'skills', label: '技能', hint: '给这个 Agent 绑定技能，管理启用状态与提示词注入' },
  { key: 'quarantine', label: '隔离区', hint: '处理被拦下的可疑记忆' },
  { key: 'overview', label: '全局总览', hint: '看每个 Agent 的人格与记忆规模' },
  { key: 'settings', label: '设置', hint: '快照间隔、保留数量、整理周期与全局检索' },
]

/**
 * 侧栏图标：线稿、16×16、`currentColor`。
 *
 * 一套七个，共用同一条笔画语言：24 格画板、四周留 3 格呼吸、1.6 线宽、
 * 圆角端点、只在「关节点」上填实心小圆。前一版的问题是密度不均
 * （盾牌里塞感叹号、三层叠片糊成一团），16px 下糊成墨点；这一版每个图标
 * 最多两条主笔画，缩到 16px 仍然认得出。
 */
export function NavGlyph(props: { kind: ViewKey }): ReactNode {
  const common = {
    width: 16,
    height: 16,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.6,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true,
  }
  const dot = (cx: number, cy: number): ReactNode =>
    createElement('circle', { cx, cy, r: 1.5, fill: 'currentColor', stroke: 'none' })

  if (props.kind === 'memory') {
    // 记忆：一张有折角的卡片 + 两条正文线——比"三层叠片"更像"被写下来的东西"。
    return createElement(
      'svg',
      common,
      createElement('path', { d: 'M6 3.5h7.5L19 9v11.5H6z' }),
      createElement('path', { d: 'M13.5 3.5V9H19' }),
      createElement('path', { d: 'M9 13.5h6M9 17h4' }),
    )
  }
  if (props.kind === 'snapshots') {
    // 快照：表盘 + 指针 + 顶端刻度，暗示"可回看的时间点"。
    return createElement(
      'svg',
      common,
      createElement('circle', { cx: 12, cy: 12, r: 8 }),
      createElement('path', { d: 'M12 7.8V12l2.8 1.7' }),
      createElement('path', { d: 'M12 4v1.4' }),
    )
  }
  if (props.kind === 'rules') {
    // 规则：三条短横线 + 三个对齐的实心点（"清单"读法，不用滑杆，避免和设置撞脸）。
    return createElement(
      'svg',
      common,
      createElement('path', { d: 'M9 6.5h10M9 12h10M9 17.5h7' }),
      dot(5.5, 6.5),
      dot(5.5, 12),
      dot(5.5, 17.5),
    )
  }
  if (props.kind === 'quarantine') {
    // 隔离：圆角方框 + 一道斜杠（"被拦在外面"），比盾牌加感叹号清爽。
    return createElement(
      'svg',
      common,
      createElement('rect', { x: 4.5, y: 4.5, width: 15, height: 15, rx: 4 }),
      createElement('path', { d: 'M8.6 15.4 15.4 8.6' }),
    )
  }
  if (props.kind === 'skills') {
    // 技能：一颗四角星 + 一个小闪光——「被点亮的能力」，与规则的清单、设置的双滑杆都区分得开。
    return createElement(
      'svg',
      common,
      createElement('path', {
        d: 'M10.5 4.5c.72 4.2 2.7 6.18 6.9 6.9-4.2.72-6.18 2.7-6.9 6.9-.72-4.2-2.7-6.18-6.9-6.9 4.2-.72 6.18-2.7 6.9-6.9Z',
      }),
      createElement('path', { d: 'M18.2 15.2v3.6M16.4 17h3.6' }),
    )
  }
  if (props.kind === 'settings') {
    // 设置：两条滑杆（横线 + 圆钮），和"规则清单"区分开。
    // 圆钮不挖洞（不填底色）：导航项在悬停/选中时底色会变，填 --dsm-bg 会留两个白斑。
    return createElement(
      'svg',
      common,
      createElement('path', { d: 'M4 8.5h16M4 15.5h16' }),
      createElement('circle', { cx: 9, cy: 8.5, r: 2.3, fill: 'none' }),
      createElement('circle', { cx: 15, cy: 15.5, r: 2.3, fill: 'none' }),
    )
  }
  return createElement(
    'svg',
    common,
    createElement('rect', { x: 4, y: 4, width: 7, height: 7, rx: 2 }),
    createElement('rect', { x: 13, y: 4, width: 7, height: 7, rx: 2 }),
    createElement('rect', { x: 4, y: 13, width: 7, height: 7, rx: 2 }),
    createElement('rect', { x: 13, y: 13, width: 7, height: 7, rx: 2 }),
  )
}
