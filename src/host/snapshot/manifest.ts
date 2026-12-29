/**
 * dsh-shared-memories — 本地快照清单（manifest）
 * ---------------------------------------------------------------------------
 * 一个快照 = `snapshots/<snapshotId>/files/` 里的文件副本 + 一份带 sha256 的清单。
 * 不依赖 Git：恢复前逐文件校验副本哈希；副本损坏就拒绝使用，绝不拿工作区或外部状态兜底。
 *
 * 目录布局（数据根）：
 *   journal/devices/<deviceId>/<UTC 日期>.jsonl   真相源（append-only）
 *   persona/<agentId>.json                        人格状态
 *   rules/pinned.md                               由 rule/pattern 升格来的规则
 *   state/<deviceId>/*.json                       多智能体总览 / 技能 / 画像 / 身份绑定
 *   memory.db                                     派生库（不进快照，启动时由 journal 重建）
 *   snapshots/<snapshotId>/manifest.json          清单（version 2）
 *   snapshots/<snapshotId>/files/<相对路径>       快照文件副本
 */

import { createHash } from 'node:crypto'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { dirname, join, relative, sep } from 'node:path'

/** 当前快照格式版本；v1 是已退役的 Git 快照，读取端只忽略、不迁移、不删除。 */
export const SNAPSHOT_FORMAT_VERSION = 2

/** 触发原因（PRD 1 / 2 的快照矩阵）。 */
export type SnapshotTrigger = 'interval' | 'idle' | 'shutdown' | 'manual' | 'pre-rollback'

/** 单个文件的清单元数据。 */
export interface SnapshotFileEntry {
  /** 相对数据根的 POSIX 路径（Windows 也统一用 `/`）。 */
  readonly path: string
  readonly sha256: string
  readonly bytes: number
  readonly kind: 'journal' | 'persona' | 'rules' | 'state' | 'meta'
}

/** 快照清单（v2 本地文件副本）。 */
export interface SnapshotManifest {
  readonly version: typeof SNAPSHOT_FORMAT_VERSION
  readonly snapshotId: string
  readonly createdAt: number
  readonly device: string
  readonly trigger: SnapshotTrigger
  readonly schemaVersion: number
  /** 快照覆盖到的 agent / workspace（多智能体总览用）。 */
  readonly agentIds: readonly string[]
  readonly workspaceIds: readonly string[]
  /** 各设备 journal 已容纳的最大 seq（回退时写截断墓碑用）。 */
  readonly journalSeq: Readonly<Record<string, number>>
  readonly files: readonly SnapshotFileEntry[]
  readonly totals: { readonly files: number; readonly bytes: number }
  readonly summary: string
}

/** 快照列表项（UI 时间轴用）。 */
export interface SnapshotSummary {
  readonly snapshotId: string
  readonly createdAt: number
  readonly device: string
  readonly trigger: SnapshotTrigger
  readonly summary: string
  readonly files: number
  readonly bytes: number
}

/** 快照目录。 */
export function snapshotDirPath(root: string, snapshotId: string): string {
  return join(root, 'snapshots', snapshotId)
}

/** 清单文件相对路径。 */
export function manifestPath(root: string, snapshotId: string): string {
  return join(snapshotDirPath(root, snapshotId), 'manifest.json')
}

/** 快照文件副本目录。 */
export function snapshotFilesPath(root: string, snapshotId: string): string {
  return join(snapshotDirPath(root, snapshotId), 'files')
}

/** 相对数据根的 POSIX 路径。 */
export function toPosixPath(root: string, absolute: string): string {
  return relative(root, absolute).split(sep).join('/')
}

/** 计算文件 sha256 与字节数；单文件体积上限由 `snapshot.maxBytes` 与排除规则兜住。 */
export async function hashFile(file: string): Promise<{ sha256: string; bytes: number }> {
  const buffer = await readFile(file)
  return { sha256: createHash('sha256').update(buffer).digest('hex'), bytes: buffer.byteLength }
}

export async function writeManifest(root: string, manifest: SnapshotManifest): Promise<string> {
  const file = manifestPath(root, manifest.snapshotId)
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
  return file
}

export async function readManifest(root: string, snapshotId: string): Promise<SnapshotManifest> {
  const raw = await readFile(manifestPath(root, snapshotId), 'utf8')
  const parsed = JSON.parse(raw) as unknown
  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    (parsed as { version?: unknown }).version !== SNAPSHOT_FORMAT_VERSION
  ) {
    throw new Error(`快照 ${snapshotId} 不是本地副本快照（version 2）`)
  }
  return parsed as SnapshotManifest
}

/** 由毫秒时间生成快照 id：`20261116T101607Z`（字典序 = 时间序）。 */
export function snapshotIdOf(at: number): string {
  return new Date(at).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')
}
