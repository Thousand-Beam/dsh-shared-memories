/**
 * dsh-shared-memories — 跨设备活动日志
 * ---------------------------------------------------------------------------
 * 多端同步最难查的一类问题是「谁在什么时候动了库」：快照 commit 只在 git 历史里，
 * 另一台机器不 `git log` 就看不见；diverge 之后更是只剩一条告警。
 *
 * 这里把每台设备的动作写成**按设备分片的 ndjson**，跟着仓库一起同步：
 *   log/devices/<deviceId>/<YYYY-MM>.ndjson
 *
 * 为什么按设备分片而不是一个总文件：
 *   - 总文件是单一共享路径，两台机器同时追写必然 add/add 冲突，把同步拖进停摆；
 *   - 分片天然无冲突，读的时候再合并排序，代价可以忽略。
 *
 * 为什么是 ndjson 而不是 markdown：
 *   - 追加一行不需要读回全文，崩溃时最多丢最后半行；
 *   - 工具侧可以直接解析成结构化结果，不用再做正则。
 *
 * 文件不参与 restore 回灌（它是日志不是状态），但会进快照提交，所以别的设备
 * pull 下来就能看见。
 */

import { mkdir, readdir, readFile, appendFile } from 'node:fs/promises'
import { join } from 'node:path'

export type ActivityKind = 'snapshot' | 'push' | 'pull' | 'restore' | 'conflict' | 'note'

export interface ActivityEntry {
  /** 毫秒时间戳（写入方本机时钟）。 */
  readonly ts: number
  /** 设备标识，和 journal 分片用的是同一个 deviceId。 */
  readonly device: string
  readonly kind: ActivityKind
  readonly snapshotId?: string
  readonly files?: number
  readonly bytes?: number
  /** 触发原因（trigger）、拉取结果等短标签。 */
  readonly detail?: string
}

const LOG_DIR = join('log', 'devices')

function monthOf(ts: number): string {
  return new Date(ts).toISOString().slice(0, 7)
}

export function activityFile(root: string, device: string, ts: number): string {
  return join(root, LOG_DIR, device, `${monthOf(ts)}.ndjson`)
}

/**
 * 追加一条。失败不抛：日志写不进去不该让快照失败，
 * 上层拿到 false 自己决定要不要告警。
 */
export async function appendActivity(root: string, entry: ActivityEntry): Promise<boolean> {
  try {
    const file = activityFile(root, entry.device, entry.ts)
    await mkdir(join(root, LOG_DIR, entry.device), { recursive: true })
    const line = JSON.stringify({
      ts: entry.ts,
      device: entry.device,
      kind: entry.kind,
      ...(entry.snapshotId === undefined ? {} : { snapshotId: entry.snapshotId }),
      ...(entry.files === undefined ? {} : { files: entry.files }),
      ...(entry.bytes === undefined ? {} : { bytes: entry.bytes }),
      ...(entry.detail === undefined ? {} : { detail: entry.detail }),
    })
    await appendFile(file, `${line}\n`, 'utf8')
    return true
  } catch {
    return false
  }
}

export interface ReadActivityOptions {
  /** 最多返回多少条（按时间倒序）。 */
  readonly limit?: number
  /** 只看某台设备（不留 = 全部）。 */
  readonly device?: string
  /** 只看某类动作。 */
  readonly kinds?: readonly ActivityKind[]
}

/** 合并所有设备分片，按时间倒序返回。读不出来就当没有，不抛。 */
export async function readActivity(
  root: string,
  options: ReadActivityOptions = {},
): Promise<ActivityEntry[]> {
  const limit = Math.max(1, Math.min(500, options.limit ?? 30))
  const base = join(root, LOG_DIR)
  let devices: string[]
  try {
    devices = await readdir(base)
  } catch {
    return []
  }
  const wanted = options.device === undefined ? devices : devices.filter((name) => name === options.device)
  const entries: ActivityEntry[] = []
  for (const device of wanted) {
    let files: string[]
    try {
      files = (await readdir(join(base, device))).filter((name) => name.endsWith('.ndjson'))
    } catch {
      continue
    }
    for (const file of files) {
      let text: string
      try {
        text = await readFile(join(base, device, file), 'utf8')
      } catch {
        continue
      }
      for (const line of text.split(/\r?\n/)) {
        if (line.trim() === '') continue
        try {
          const parsed = JSON.parse(line) as ActivityEntry
          if (typeof parsed.ts !== 'number' || typeof parsed.kind !== 'string') continue
          if (options.kinds !== undefined && !options.kinds.includes(parsed.kind)) continue
          entries.push({ ...parsed, device: parsed.device ?? device })
        } catch {
          // 半行（写入时被 kill）直接跳过，不影响其它行。
        }
      }
    }
  }
  entries.sort((left, right) => right.ts - left.ts)
  return entries.slice(0, limit)
}

/** 给工具/面板用的一行摘要。 */
export function describeActivity(entry: ActivityEntry): string {
  const at = new Date(entry.ts).toISOString().replace('T', ' ').slice(0, 19)
  const parts = [at, entry.device, entry.kind]
  if (entry.snapshotId !== undefined) parts.push(entry.snapshotId)
  if (entry.files !== undefined) parts.push(`${entry.files} 文件`)
  if (entry.detail !== undefined) parts.push(entry.detail)
  return parts.join(' · ')
}
