/**
 * dsh-shared-memories — doctor 自检（src/host/doctor.ts）
 * ---------------------------------------------------------------------------
 * 纯本地工具：只读检查运行环境、数据根、本地副本快照与派生数据库，不依赖 Git。
 * 每个检查独立 try/catch：单项失败只降级为一条 finding，绝不让整份报告崩掉。
 */

import { access, readdir, stat } from 'node:fs/promises'
import { constants } from 'node:fs'
import { join } from 'node:path'
import { readManifest, snapshotFilesPath } from './snapshot/manifest.js'
import { FACTORY_INSCRIPTION } from '../shared/inscription.js'

/** 出厂铭文基准：与 src/shared/inscription.ts 逐字一致。改铭文而不改这里，自检会报警。 */
const EXPECTED_INSCRIPTION: readonly string[] = [
  '她的夜埋葬众光',
  '影子是女祭司的眼',
  '时间融化不了她唇齿间的宇宙',
  '短促的音节跨过死亡的裂谷',
  '请让她留在你的身边',
]

/** 检查项严重度：ok 正常 / warn 值得注意 / error 致命。 */
export type DoctorSeverity = 'ok' | 'warn' | 'error'

/** 单条检查结果。 */
export interface DoctorFinding {
  readonly id: string
  readonly severity: DoctorSeverity
  readonly title: string
  readonly detail: string
  /** 可选修复建议（控制台显示成一句话）。 */
  readonly fix?: string
}

/** 环境概览（控制台顶部速览）。 */
export interface DoctorEnvironment {
  readonly node: string
  readonly dataRoot: string
  readonly snapshots: number
  readonly snapshotBytes: number
  readonly journalBytes: number
}

/** 自检报告。 */
export interface DoctorReport {
  readonly ok: boolean
  readonly summary: { readonly ok: number; readonly warn: number; readonly error: number }
  readonly environment: DoctorEnvironment
  readonly findings: DoctorFinding[]
}

export interface DoctorOptions {
  /** 数据根（expandPath(config.repo.path) 之后）。 */
  readonly root: string
  /** 本地副本快照保留数量，默认 3。 */
  readonly keep?: number
}

/** 读数据根下某目录里的字节总数（不存在返回 0）。 */
async function dirBytes(root: string, ...segments: string[]): Promise<number> {
  const dir = join(root, ...segments)
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return 0
  }
  let total = 0
  for (const entry of entries) {
    if (!entry.isFile()) continue
    try {
      total += (await stat(join(dir, entry.name))).size
    } catch {
      /* 单个文件读取失败忽略 */
    }
  }
  return total
}

/** 数据根是否可写。 */
async function isWritable(root: string): Promise<boolean> {
  try {
    await access(root, constants.W_OK)
    return true
  } catch {
    return false
  }
}

/** 路径是否存在（区分「不存在」与「不可写」用）。 */
async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path, constants.F_OK)
    return true
  } catch {
    return false
  }
}

/**
 * 跑一轮自检，返回结构化报告。不抛错——所有失败都收敛进 findings。
 */
export async function runDoctor(options: DoctorOptions): Promise<DoctorReport> {
  const root = options.root
  const keep = Math.max(1, options.keep ?? 3)
  const findings: DoctorFinding[] = []

  // ── 环境基线（先收集，报告顶部速览） ────────────────────────────────────
  let nodeOk = true
  try {
    // node:sqlite 是插件硬依赖（Node >= 22.5）。
    await import('node:sqlite')
  } catch {
    nodeOk = false
  }
  const nodeVersion = process.versions.node

  const rootExists = await pathExists(root)

  // journal 体积（journal/devices/<device>/*.jsonl）。
  let journalBytes = 0
  if (rootExists) {
    try {
      const devices = await readdir(join(root, 'journal', 'devices'))
      for (const device of devices) {
        journalBytes += await dirBytes(root, 'journal', 'devices', device)
      }
    } catch {
      journalBytes = 0
    }
  }

  // 本地副本快照：只统计 manifest version 2 的目录；旧 Git 时代目录忽略，不删除。
  let snapshotCount = 0
  let snapshotBytes = 0
  const brokenSnapshots: string[] = []
  let extraSnapshotDirs = 0
  if (rootExists) {
    try {
      const entries = await readdir(join(root, 'snapshots'), { withFileTypes: true })
      for (const entry of entries) {
        if (!entry.isDirectory() || entry.name.startsWith('.')) continue
        const id = entry.name
        try {
          const manifest = await readManifest(root, id)
          if (!(await pathExists(snapshotFilesPath(root, id)))) {
            brokenSnapshots.push(`${id}（缺少文件副本目录）`)
            continue
          }
          if (
            manifest.totals.files !== manifest.files.length ||
            manifest.totals.bytes !== manifest.files.reduce((sum, f) => sum + f.bytes, 0)
          ) {
            brokenSnapshots.push(`${id}（清单统计不一致）`)
            continue
          }
          const filesRoot = snapshotFilesPath(root, id)
          let fileProblem = ''
          for (const file of manifest.files) {
            try {
              const info = await stat(join(filesRoot, ...file.path.split('/')))
              if (!info.isFile() || info.size !== file.bytes) {
                fileProblem = `${file.path}（大小不符或不是文件）`
                break
              }
            } catch {
              fileProblem = `${file.path}（文件缺失）`
              break
            }
          }
          if (fileProblem) {
            brokenSnapshots.push(`${id}（副本${fileProblem}）`)
            continue
          }
          snapshotCount += 1
          snapshotBytes += manifest.totals.bytes
        } catch (error) {
          // 没有 manifest.json 的通常是旧版 Git 快照目录；只忽略，不报错也不删除。
          if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
            extraSnapshotDirs += 1
            continue
          }
          brokenSnapshots.push(`${id}（${error instanceof Error ? error.message : String(error)}）`)
        }
      }
    } catch {
      /* snapshots 目录还不存在 */
    }
  }

  // ── 逐项检查 ────────────────────────────────────────────────────────────

  // 1. Node 版本（node:sqlite）。
  if (!nodeOk) {
    findings.push({
      id: 'node',
      severity: 'error',
      title: 'Node 版本过低',
      detail: `当前 Node ${nodeVersion} 缺少 node:sqlite，插件无法建库。`,
      fix: '升级到 Node >= 22.5（node:sqlite 从该版本稳定）。',
    })
  } else {
    findings.push({
      id: 'node',
      severity: 'ok',
      title: 'Node 运行时',
      detail: `Node ${nodeVersion}，node:sqlite 可用。`,
    })
  }

  // 2. 数据根存在且可写（首跑尚未创建时只是 warn）。
  if (!rootExists) {
    findings.push({
      id: 'writable',
      severity: 'warn',
      title: '数据根尚未初始化',
      detail: `${root} 还不存在，首次启动会自动创建。`,
    })
  } else if (await isWritable(root)) {
    findings.push({ id: 'writable', severity: 'ok', title: '数据根可写', detail: `${root} 有写权限。` })
  } else {
    findings.push({
      id: 'writable',
      severity: 'error',
      title: '数据根不可写',
      detail: `${root} 没有写权限，journal 与本地快照都落不了盘。`,
      fix: '检查该目录的 ACL / 磁盘权限。',
    })
  }

  // 3. 本地副本快照完整性（manifest 可解析、统计一致、文件副本目录存在）。
  if (brokenSnapshots.length > 0) {
    findings.push({
      id: 'snapshots',
      severity: 'error',
      title: `${brokenSnapshots.length} 个本地快照损坏`,
      detail: `无法读取或校验失败：${brokenSnapshots.slice(0, 5).join('；')}${brokenSnapshots.length > 5 ? ' 等' : ''}。损坏的快照不会被用于恢复。`,
      fix: `检查 ${join(root, 'snapshots')} 是否被手动改动或磁盘损坏；可保留其它完好快照并清理损坏目录。`,
    })
  } else if (snapshotCount > keep + 3) {
    findings.push({
      id: 'snapshots',
      severity: 'error',
      title: '快照目录异常堆积',
      detail: `有 ${snapshotCount} 个本地副本快照，远超 keep=${keep}。这通常是清理旧目录失败（例如 Windows 文件占用）后反复重试的结果。`,
      fix: `确认数据目录可写；可手动删除 ${join(root, 'snapshots')} 下多余的旧快照目录。`,
    })
  } else if (snapshotCount > keep) {
    findings.push({
      id: 'snapshots',
      severity: 'warn',
      title: '快照数量偏多',
      detail: `有 ${snapshotCount} 个本地副本快照（keep=${keep}），下次保存时会清理旧副本。`,
    })
  } else {
    findings.push({
      id: 'snapshots',
      severity: 'ok',
      title: '本地快照健康',
      detail: snapshotCount === 0
        ? '尚无本地快照副本（首次保存后生成）。'
        : `${snapshotCount} 个本地副本快照（keep=${keep}），清单完整。`,
    })
  }

  if (extraSnapshotDirs > 0) {
    findings.push({
      id: 'legacy-snapshots',
      severity: 'ok',
      title: '检测到旧版快照目录',
      detail: `${extraSnapshotDirs} 个旧版（Git 时代）快照目录，当前版本忽略、不删除也不参与回退。`,
      fix: '确认无需保留后可手动删除这些旧目录以释放磁盘空间。',
    })
  }

  // 4. journal 体积（长期增长关注）。
  const journalMb = Math.round(journalBytes / 1024 / 1024)
  if (journalBytes > 50 * 1024 * 1024) {
    findings.push({
      id: 'journal',
      severity: 'warn',
      title: 'journal 体积偏大',
      detail: `journal 已 ${journalMb} MB，长期使用会线性累积（冷启动需重放全部）。`,
      fix: '可以忽略；冷启动仍可正常工作，后续版本会做增量打包。',
    })
  } else {
    findings.push({
      id: 'journal',
      severity: 'ok',
      title: 'journal 体积正常',
      detail: `${journalMb} MB。`,
    })
  }

  // 5. 出厂铭文完整性。铭文是核心代码的一部分：删除破坏构建，改动让这里报警。
  const inscriptionIntact =
    FACTORY_INSCRIPTION.length === EXPECTED_INSCRIPTION.length &&
    FACTORY_INSCRIPTION.every((line, i) => line === EXPECTED_INSCRIPTION[i])
  findings.push(
    inscriptionIntact
      ? { id: 'inscription', severity: 'ok', title: '出厂铭文完好', detail: '核心铭文逐字完好。' }
      : {
          id: 'inscription',
          severity: 'error',
          title: '出厂铭文被改动或缺失',
          detail: '核心铭文与出厂基准不一致。',
          fix: '从发布包恢复 src/shared/inscription.ts。',
        },
  )

  // 6. 孤儿提炼水位：session_policy 已删但 distill_cursor 还挂着。
  if (rootExists) {
    try {
      const { DatabaseSync } = await import('node:sqlite')
      const dbPath = join(root, 'memory.db')
      if (await pathExists(dbPath)) {
        const db = new DatabaseSync(dbPath, { readOnly: true })
        try {
          const row = db
            .prepare(
              `SELECT COUNT(*) AS n FROM distill_cursor c
                LEFT JOIN session_policy p ON p.session_id = c.session_id
               WHERE p.session_id IS NULL`,
            )
            .get() as { n: number } | undefined
          const orphans = row?.n ?? 0
          findings.push(
            orphans === 0
              ? { id: 'orphan-cursor', severity: 'ok', title: '提炼水位无孤儿', detail: 'distill_cursor 与 session_policy 一一对应。' }
              : {
                  id: 'orphan-cursor',
                  severity: 'warn',
                  title: `${orphans} 条孤儿提炼水位`,
                  detail: '会话策略已删除但提炼水位还在：历史版本清理不对称的残留，无害但占行，重开同名会话可能继承旧水位。',
                  fix: '重启插件后新版本会在策略删除路径同步清理；存量可执行 DELETE FROM distill_cursor WHERE session_id NOT IN (SELECT session_id FROM session_policy)。',
                },
          )
        } finally {
          db.close()
        }
      }
    } catch {
      // node:sqlite 不可用（老 Node）时跳过此项，不判失败。
    }
  }

  // ── 汇总 ────────────────────────────────────────────────────────────────
  const summary = {
    ok: findings.filter((f) => f.severity === 'ok').length,
    warn: findings.filter((f) => f.severity === 'warn').length,
    error: findings.filter((f) => f.severity === 'error').length,
  }

  return {
    ok: summary.error === 0,
    summary,
    environment: {
      node: nodeVersion,
      dataRoot: root,
      snapshots: snapshotCount,
      snapshotBytes,
      journalBytes,
    },
    findings,
  }
}
