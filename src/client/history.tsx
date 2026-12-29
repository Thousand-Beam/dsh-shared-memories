/**
 * dsh-shared-memories — 本机副本快照时间轴（client/history.tsx）
 * ---------------------------------------------------------------------------
 * 快照是本机数据目录的副本存档点：每张卡只展示触发方式、时间、短 snapshotId、
 * 设备、摘要与文件/字节规模；自动清理只按新旧轮转，没有需要手动保留的例外。
 *
 * 视觉核心是那条**垂直连线**：`.dsm-timeline::before` 画线，`.dsm-node::before`
 * 画节点圆点（最新节点放大 1.25），所以这里只管数据顺序，不要再自己拼 border-left，
 * 否则线会画两遍。
 *
 * 顺序：新 → 旧（createdAt 倒序）。回退有二次确认：回退前服务端会自动保存一份
 * “回退前保护”快照，回退后需要重启 DSH，派生库会清理并从旧副本重建到所选时间点。
 */

import { useState, type ReactNode } from 'react'
import type { SnapshotNode } from '../shared/console-api.js'
import { api } from './api.js'
import { useConsole, useStore } from './state.js'
import { triggerLabel } from './i18n.js'
import { formatBytes, formatDateTime, formatRelative, shortId } from './format.js'
import { CardSkeleton, EmptyState, Modal, Stat, Tag } from './ui.js'

const TRIGGER_TONE: Record<SnapshotNode['trigger'], 'accent' | 'ok' | 'warn' | 'danger' | 'idle'> = {
  manual: 'accent',
  shutdown: 'ok',
  interval: 'idle',
  idle: 'idle',
  'pre-rollback': 'warn',
}

const TRIGGERS: ReadonlyArray<SnapshotNode['trigger']> = ['manual', 'shutdown', 'interval', 'idle', 'pre-rollback']

/** 触发方式 → 节点颜色（CSS 变量），时间轴圆点与图例共用同一套，避免两处色差。 */
function triggerColor(trigger: SnapshotNode['trigger']): string {
  const tone = TRIGGER_TONE[trigger]
  return tone === 'idle' ? 'var(--dsm-idle)' : `var(--dsm-${tone})`
}

export function HistoryView(): ReactNode {
  const store = useStore()
  const state = useConsole((snapshot) => snapshot)
  const [pendingRollback, setPendingRollback] = useState<SnapshotNode | null>(null)
  const [busy, setBusy] = useState(false)
  /** 回退成功后的持续提示（服务端返回的 note）；重启 DSH 前一直留在页面顶部。 */
  const [rollbackNote, setRollbackNote] = useState('')

  const nodes = [...state.snapshots].sort((left, right) => right.createdAt - left.createdAt)
  const totalBytes = nodes.reduce((sum, node) => sum + node.bytes, 0)

  const refresh = async (): Promise<void> => {
    const [snapshots, memories] = await Promise.all([
      api.snapshots(state.activeAgentId),
      api.memories({ agentId: state.activeAgentId, global: state.filters.global }),
    ])
    store.patch({ snapshots, memories })
  }

  const doRollback = async (node: SnapshotNode): Promise<void> => {
    setBusy(true)
    try {
      const result = await api.rollback(node.snapshotId)
      setPendingRollback(null)
      const safety = result.safetySnapshotId === ''
        ? '已自动保存保护快照'
        : `已自动保存保护快照（${shortId(result.safetySnapshotId)}）`
      const note = (result.note ?? '').trim()
      setRollbackNote(note === '' ? `${safety}；重启 DSH 后生效。` : note)
      store.toast('ok', `已回退到 ${shortId(node.snapshotId)}：${safety}，重启 DSH 后生效`)
      // 回退本身已经成功；列表刷新失败不该被误报成“回退失败”，下次轮询会补上。
      try {
        await refresh()
      } catch {
        // 忽略：保留当前列表，等下一次轮询。
      }
    } catch (cause) {
      store.toast('error', cause instanceof Error ? cause.message : '回退失败')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className='dsm-page'>
      <div className='dsm-card dsm-card--flat'>
        <div className='dsm-row dsm-row--wrap' style={{ gap: 10 }}>
          <span className='dsm-h2'>本机副本快照</span>
          <Tag tone='outline'>保留 {state.snapshotKeep} 个</Tag>
          <span className='dsm-spacer' />
          <Stat value={<span className='dsm-num'>{nodes.length}</span>} label='快照' />
          <Stat value={formatBytes(totalBytes)} label='占用' />
        </div>
        <span className='dsm-caption'>快照是本机分身的副本存档点，可回退到所选时间点；超过保留数会自动清理最旧的</span>
        <div className='dsm-legend' style={{ marginTop: 10 }}>
          {TRIGGERS.map((trigger) => (
            <span className='dsm-legend-item' key={trigger}>
              <span className='dsm-legend-swatch' style={{ background: triggerColor(trigger) }} />
              {triggerLabel(trigger)}
            </span>
          ))}
        </div>
      </div>

      {rollbackNote === '' ? null : (
        <div className='dsm-card dsm-card--flat'>
          <div className='dsm-row dsm-row--wrap' style={{ gap: 8 }}>
            <Tag tone='warn'>待重启</Tag>
            <span className='dsm-caption'>{rollbackNote}</span>
          </div>
        </div>
      )}

      {state.status === 'loading' && nodes.length === 0 ? (
        <div className='dsm-stack'>
          <CardSkeleton rows={2} />
          <CardSkeleton rows={2} />
        </div>
      ) : nodes.length === 0 ? (
        <EmptyState
          icon='🕒'
          title='还没有任何本机快照'
          hint='手动保存一次，或者等它空闲/关机时自动保存，这里就会出现第一份本机副本快照。'
        />
      ) : (
        <div className='dsm-timeline'>
          {nodes.map((node, index) => (
            <div
              className='dsm-node'
              key={node.snapshotId}
              data-latest={index === 0}
              style={{ ['--dsm-node-color' as string]: triggerColor(node.trigger) }}
            >
              <div className='dsm-card dsm-node-card'>
                <div className='dsm-node-meta'>
                  <Tag tone={TRIGGER_TONE[node.trigger]}>{triggerLabel(node.trigger)}</Tag>
                  <span className='dsm-num' title={formatDateTime(node.createdAt)}>
                    {formatRelative(node.createdAt)}
                  </span>
                  <span className='dsm-muted'>{node.device}</span>
                  <span className='dsm-spacer' />
                </div>

                <div className='dsm-node-summary'>{node.summary}</div>

                <div className='dsm-node-meta' style={{ marginTop: 8 }}>
                  <span className='dsm-mono dsm-muted' title={node.snapshotId}>
                    {shortId(node.snapshotId)}
                  </span>
                  <span className='dsm-muted'>·</span>
                  <span className='dsm-num'>{node.files} 个文件</span>
                  <span className='dsm-muted'>·</span>
                  <span className='dsm-num'>{formatBytes(node.bytes)}</span>
                  <span className='dsm-spacer' />
                  <button
                    type='button'
                    className='dsm-btn dsm-btn--sm'
                    onClick={() => setPendingRollback(node)}
                    disabled={index === 0}
                    title={index === 0 ? '已经是最新的快照' : '把本机资料回退到这个时间点'}
                  >
                    回退到此
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {pendingRollback === null ? null : (
        <Modal
          title='确认回退'
          onClose={() => {
            if (!busy) setPendingRollback(null)
          }}
          actions={
            <>
              <button type='button' className='dsm-btn dsm-btn--ghost' onClick={() => setPendingRollback(null)} disabled={busy}>
                取消
              </button>
              <button
                type='button'
                className='dsm-btn dsm-btn--primary'
                onClick={() => {
                  void doRollback(pendingRollback)
                }}
                disabled={busy}
              >
                {busy ? '回退中…' : '确认回退'}
              </button>
            </>
          }
        >
          <div className='dsm-stack' style={{ gap: 10 }}>
            <p>
              本机资料会回到 <span className='dsm-mono'>{shortId(pendingRollback.snapshotId)}</span>
              （{formatDateTime(pendingRollback.createdAt)}）时的状态。回退前会自动保存一份
              “回退前保护”快照，当前资料不会丢；回退后需要重启 DSH，派生库会清理并从旧副本重建到这个时间点。
            </p>
            <div className='dsm-quote'>{pendingRollback.summary}</div>
          </div>
        </Modal>
      )}
    </div>
  )
}
