/**
 * dsh-shared-memories — 首屏冷启动骨架（client/panel/panel-booting.tsx）
 * ---------------------------------------------------------------------------
 * bootstrap 尚未收敛时占住面板壳：侧栏占位行 + 恢复相位文案。
 */

import type { ReactNode } from 'react'
import type { ConsoleState } from '../state.js'
import { phaseLabel } from '../i18n.js'
import { SkeletonLine } from '../ui.js'
import { NAV } from './nav.js'

export function PanelBooting(props: { phase: ConsoleState['phase']; phaseDetail: string }): ReactNode {
  return (
    <div className='dsm-root'>
      <aside className='dsm-sidebar'>
        <div className='dsm-brand'>
          <div className='dsm-brand-title'>共享记忆</div>
          <div className='dsm-brand-sub'>正在冷启动恢复…</div>
        </div>
        {NAV.map((item) => (
          <div key={item.key} style={{ padding: '8px 10px' }}>
            <SkeletonLine width={item.label.length * 13} height={12} />
          </div>
        ))}
      </aside>
      <div className='dsm-main'>
        <div className='dsm-loading'>
          <div className='dsm-spinner' />
          <div className='dsm-loading-text'>{phaseLabel(props.phase)}</div>
          {props.phaseDetail === '' ? null : <div className='dsm-loading-detail'>{props.phaseDetail}</div>}
        </div>
      </div>
    </div>
  )
}
