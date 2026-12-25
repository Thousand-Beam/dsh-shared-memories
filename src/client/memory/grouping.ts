/**
 * dsh-shared-memories — 记忆总览：按类型分组与折叠预览（client/memory/grouping.ts）
 * ---------------------------------------------------------------------------
 * 纯函数：只根据已载入的记忆算分组与预览文案，不发请求、不持有状态。
 */

import type { MemoryCard } from '../../shared/console-api.js'
import { KIND_ORDER } from '../i18n.js'

const KIND_HINT: Record<string, string> = {
  fact: '客观事实与状态',
  pitfall: '踩过的坑与教训',
  decision: '已经定下来的做法',
  preference: '口味与习惯',
  episode: '一段经过',
}

export function previewText(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length <= 78 ? flat : `${flat.slice(0, 78)}…`
}

export function groupByKind(memories: MemoryCard[]): Array<{ kind: string; items: MemoryCard[]; hint: string }> {
  const buckets = new Map<string, MemoryCard[]>()
  for (const card of memories) {
    const list = buckets.get(card.kind)
    if (list) list.push(card)
    else buckets.set(card.kind, [card])
  }
  const known = KIND_ORDER.filter((kind) => buckets.has(kind))
  const unknown = [...buckets.keys()].filter((kind) => !(KIND_ORDER as readonly string[]).includes(kind)).sort()
  return [...known, ...unknown].map((kind) => ({
    kind,
    items: buckets.get(kind) ?? [],
    hint: KIND_HINT[kind] ?? '',
  }))
}
