/**
 * dsh-shared-memories — 记忆总览：状态与情感配色（client/memory/palette.ts）
 * ---------------------------------------------------------------------------
 * 只用来给胶囊小圆点 / 状态点选色；真正的颜色定义在 styles.ts。
 */

import type { MemoryCard } from '../../shared/console-api.js'

/* ── 配色 --- 只用来给胶囊小圆点上色，真正的颜色定义在 styles.ts ────────── */

export const EMOTION_DOT: Record<string, string> = {
  joy: 'var(--dsm-joy)',
  anxiety: 'var(--dsm-anxiety)',
  frustration: 'var(--dsm-frustration)',
  pride: 'var(--dsm-pride)',
  curiosity: 'var(--dsm-curiosity)',
  anger: 'var(--dsm-anger)',
  sadness: 'var(--dsm-sadness)',
  neutral: 'var(--dsm-neutral)',
}

export const STATUS_TONE: Record<MemoryCard['status'], 'ok' | 'warn' | 'danger' | 'idle' | 'accent'> = {
  active: 'ok',
  merged: 'accent',
  quarantined: 'danger',
  forgotten: 'idle',
}

export const STATUS_DOT: Record<MemoryCard['status'], 'ok' | 'warn' | 'danger' | 'idle'> = {
  active: 'ok',
  merged: 'idle',
  quarantined: 'danger',
  forgotten: 'idle',
}
