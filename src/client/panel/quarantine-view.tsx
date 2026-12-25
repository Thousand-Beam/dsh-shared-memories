/**
 * dsh-shared-memories — 隔离区视图（client/panel/quarantine-view.tsx）
 * ---------------------------------------------------------------------------
 * 低信任或可疑来源的记忆先落到这里：逐条销毁或放行。
 */

import type { ReactNode } from 'react'
import { api } from '../api.js'
import { useConsole, useStore } from '../state.js'
import { reasonLabel } from '../i18n.js'
import { formatRelative } from '../format.js'
import { EmptyState, Tag } from '../ui.js'

/* ── 隔离区 ───────────────────────────────────────────────────────────── */

export function QuarantineView(): ReactNode {
  const store = useStore()
  const state = useConsole((snapshot) => snapshot)

  const act = async (kind: 'approve' | 'destroy', quarantineId: string): Promise<void> => {
    try {
      if (kind === 'approve') await api.approve(quarantineId, 'user')
      else await api.destroy(quarantineId, 'user')
      const rows = await api.quarantine(state.activeAgentId)
      store.patch({ quarantine: rows })
      store.toast('ok', kind === 'approve' ? '已放行，条目回到正常记忆池' : '已销毁该条目')
    } catch (cause) {
      store.toast('error', cause instanceof Error ? cause.message : '处置失败')
    }
  }

  return (
    <div className='dsm-page'>
      <div className='dsm-card dsm-card--flat'>
        <div className='dsm-row' style={{ gap: 10 }}>
          <span className='dsm-h2'>隔离区</span>
          <Tag tone='outline'>{state.quarantine.length} 条待处置</Tag>
          <span className='dsm-spacer' />
          <span className='dsm-caption'>低信任或可疑来源的记忆会先落到这里，不会直接进上下文</span>
        </div>
      </div>

      {state.quarantine.length === 0 ? (
        <EmptyState icon='✅' title='隔离区是空的' hint='没有条目被拦下来，说明最近的写入都过了信任检查。' />
      ) : (
        <div className='dsm-stack'>
          {state.quarantine.map((item) => (
            <article className='dsm-card' key={item.quarantineId}>
              <div className='dsm-card-head'>
                <Tag tone='danger'>已隔离</Tag>
                <Tag tone='idle' title='风险分越高，越建议销毁而不是放行'>风险分 {Math.round(item.score * 100)}%</Tag>
                <span className='dsm-spacer' />
                <span className='dsm-caption'>{formatRelative(item.createdAt)}</span>
              </div>
              <div className='dsm-card-body' title={item.reason}>
                {reasonLabel(item.reason)}
              </div>
              <div className='dsm-card-foot'>
                <span className='dsm-mono dsm-truncate' style={{ maxWidth: '60%' }} title={item.payload}>
                  {item.payload}
                </span>
                <span className='dsm-spacer' />
                <button type='button' className='dsm-btn dsm-btn--sm dsm-btn--ghost' onClick={() => void act('destroy', item.quarantineId)}>
                  销毁
                </button>
                <button type='button' className='dsm-btn dsm-btn--sm' onClick={() => void act('approve', item.quarantineId)}>
                  放行
                </button>
              </div>
            </article>
          ))}
        </div>
      )}
    </div>
  )
}
