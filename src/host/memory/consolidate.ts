/**
 * dsh-shared-memories — 夜间整理（Consolidator）
 * ---------------------------------------------------------------------------
 * PRD 4 的"睡眠机制"。三件事，按危险性从低到高排：
 *
 *   ① 精确去重：同 workspace/agent/kind 下，正文归一化后完全相同的活跃版本
 *      → 保留质量最高的那条，其余实体标 `status='merged'`（**不删**，可回溯）
 *   ② 近似合并：不同 subjectKey 但 token 集合 Jaccard ≥ 0.85 的同 kind 记忆
 *      → 同样标 merged，并在幸存版本上记 `supersedes` 指向被合并的版本
 *   ③ 修剪：`salience < 0.15` 且 90 天没被召回过的实体 → `status='forgotten'`，
 *      同时关闭活跃版本。**从不物理删除**：记忆是资产，不是垃圾。
 *
 * 所有动作都写 journal（`memory.forget` / `entity.upsert`），所以"整理错了"
 * 还能靠 git 回退救回来——这是这套设计敢自动整理的前提。
 */

import type { Journal } from '../../shared/journal.js'
import type { Scope } from '../../shared/scope.js'
import type { SqlDriver } from '../../shared/types.js'

export interface ConsolidateOptions {
  readonly db: SqlDriver
  readonly journal: Journal
  /** 修剪阈值：salience 低于它才考虑修剪。 */
  readonly pruneBelow?: number
  /** 修剪冷却期（天）：这段时间内被召回过的记忆不动。 */
  readonly pruneAfterDays?: number
  /** 近似合并的相似度阈值（0..1）。 */
  readonly similarityGate?: number
  /** 每 30 天未召回，salience 乘以该倍率（v0.6.8 起真正生效）。 */
  readonly stalePenalty?: number
  readonly clock?: () => number
  readonly onWarn?: (message: string) => void
}

export interface ConsolidateReport {
  readonly scanned: number
  readonly deduped: number
  readonly merged: number
  readonly pruned: number
  /** 本轮因长期未召回而被下调的 salience 条数。 */
  readonly decayed: number
  /** 只演练不落库（UI 上"预览整理结果"用）。 */
  readonly dryRun: boolean
}

interface ActiveRow {
  entity_id: string
  workspace_id: string
  agent_id: string
  kind: string
  subject_key: string
  text: string
  trust: number
  salience: number
  updated_at: number
  last_recalled_at: number
}

export class Consolidator {
  readonly #db: SqlDriver
  readonly #journal: Journal
  readonly #pruneBelow: number
  readonly #pruneAfterMs: number
  readonly #similarityGate: number
  readonly #stalePenalty: number
  readonly #clock: () => number
  readonly #onWarn: (message: string) => void

  constructor(options: ConsolidateOptions) {
    this.#db = options.db
    this.#journal = options.journal
    this.#pruneBelow = options.pruneBelow ?? 0.15
    this.#pruneAfterMs = (options.pruneAfterDays ?? 90) * 86_400_000
    this.#similarityGate = options.similarityGate ?? 0.85
    this.#stalePenalty = options.stalePenalty ?? 0.5
    this.#clock = options.clock ?? Date.now
    this.#onWarn = options.onWarn ?? (() => {})
  }

  /**
   * 跑一轮整理。传 `scope` 只整理一个工作区/智能体（UI 手动触发），
   * 不传就全库整理（夜间定时任务）。
   */
  run(scope?: Scope, options: { dryRun?: boolean } = {}): ConsolidateReport {
    const dryRun = options.dryRun ?? false
    const rows = this.#loadActive(scope)
    const now = this.#clock()

    const { deduped, merged } = this.#mergeSimilar(rows, dryRun)
    const decayed = this.#applyDecay(rows, now, dryRun)
    const prunedIds = this.#pickPrune(rows, now)
    if (!dryRun && prunedIds.length > 0) this.#applyPrune(prunedIds, now)

    return { scanned: rows.length, deduped, merged, pruned: prunedIds.length, decayed, dryRun }
  }

  /** 记录召回：把"最近被用到"这件事落库，修剪才有依据。 */
  markRecalled(entityIds: readonly string[], at = this.#clock()): void {
    if (entityIds.length === 0) return
    const placeholders = entityIds.map(() => '?').join(',')
    this.#db.run(
      `UPDATE memory_entity SET last_recalled_at = ? WHERE entity_id IN (${placeholders})`,
      [at, ...entityIds],
    )
  }

  // ── 内部 ────────────────────────────────────────────────────────────────

  /**
   * 遗忘曲线（v0.6.8）：按「距离上次召回多少天」下调 salience。
   *
   * 之前这套参数（stalePenalty / pruneBelow）全是死配置：salience 恒为 0.5，
   * 剪枝条件 `salience < 0.15` 永远不成立，于是记忆只进不出。
   * 这里每 30 天乘一次 stalePenalty（默认 0.5，即 30 天 0.25、60 天 0.125），
   * 基准固定为 0.5 并取 min()，重复执行结果不变（幂等）。
   */
  #applyDecay(rows: ActiveRow[], now: number, dryRun: boolean): number {
    let changed = 0
    for (const row of rows) {
      const anchor = Math.max(row.last_recalled_at || 0, row.updated_at || 0)
      const days = (now - anchor) / 86_400_000
      if (!(days >= 30)) continue
      const steps = Math.floor(days / 30)
      const target = Math.min(row.salience, 0.5 * Math.pow(this.#stalePenalty, steps))
      if (!(target < row.salience - 1e-9)) continue
      row.salience = target
      changed++
      if (!dryRun) {
        this.#db.run(`UPDATE memory_entity SET salience = ? WHERE entity_id = ?`, [
          Number(target.toFixed(4)),
          row.entity_id,
        ])
      }
    }
    return changed
  }

  #loadActive(scope?: Scope): ActiveRow[] {
    const where = [
      `e.status = 'active'`,
      `v.valid_until IS NULL`,
      scope ? `e.workspace_id = ?` : '',
      scope ? `e.agent_id = ?` : '',
    ]
      .filter(Boolean)
      .join(' AND ')
    const params: unknown[] = scope ? [scope.workspaceId, scope.agentId] : []
    try {
      return this.#db.all<ActiveRow>(
        `SELECT e.entity_id, e.workspace_id, e.agent_id, e.kind, e.subject_key,
                v.text, e.trust, e.salience, v.created_at AS updated_at,
                e.last_recalled_at
           FROM memory_entity e
           JOIN memory_version v ON v.entity_id = e.entity_id
          WHERE ${where}`,
        params,
      )
    } catch (error) {
      this.#onWarn(`读取活跃记忆失败：${error instanceof Error ? error.message : String(error)}`)
      return []
    }
  }

  /** ① + ②：先按正文精确分组，再在同 kind 内做近似聚类。 */
  #mergeSimilar(
    rows: readonly ActiveRow[],
    dryRun: boolean,
  ): { deduped: number; merged: number; touched: boolean } {
    const buckets = new Map<string, ActiveRow[]>()
    for (const row of rows) {
      const key = `${row.workspace_id}\u0000${row.agent_id}\u0000${row.kind}`
      const list = buckets.get(key)
      if (list) list.push(row)
      else buckets.set(key, [row])
    }

    let deduped = 0
    let merged = 0
    let touched = false

    for (const list of buckets.values()) {
      if (list.length < 2) continue
      for (const cluster of this.#clusterBucket(list)) {
        if (cluster.length < 2) continue
        const keeper = pickKeeper(cluster)
        const keeperText = normalizeText(keeper.text)
        for (const loser of cluster) {
          if (loser.entity_id === keeper.entity_id) continue
          const exact = normalizeText(loser.text) === keeperText
          if (exact) deduped++
          else merged++
          touched = true
          if (dryRun) continue
          this.#markMerged(loser, keeper)
        }
      }
    }
    return { deduped, merged, touched }
  }

  /**
   * 桶内近似聚类（v0.6.9）。
   *
   * 老写法是纯 O(n²)：每一行都去和已建每个簇的每个成员算 Jaccard，而且
   * `normalizeText` / `tokens` 全在双层循环里重算。7,754 条真实数据跑一轮
   * 实测 121 秒；而 `run()` 是同步调用，跑在宿主进程的事件循环上——于是每
   * 到整理时间，DSH 的 HTTP 请求全部排队，UI 就停在「载入历史…」。
   *
   * 现在改用前缀过滤（PPJoin 那套）：
   *   1. 每行只算一次 normalizeText 和 token 集合；
   *   2. token 按「桶内出现频次」升序排——稀有 token 才有区分度；
   *   3. 若 Jaccard(A,B) ≥ gate，则 A、B 的前缀必有交集
   *      （前缀长度 = |t| - ceil(gate·|t|) + 1），只比对前缀命中的候选；
   *   4. 叠加长度过滤：min(|A|,|B|) ≥ gate·max(|A|,|B|)。
   *
   * 判定语义与老实现完全一致：仍按出现顺序，并入「第一个有成员相似的簇」，
   * 只是候选集从全桶降到前缀命中的那几条。
   */
  #clusterBucket(list: readonly ActiveRow[]): ActiveRow[][] {
    const gate = this.#similarityGate
    interface Prepared {
      readonly row: ActiveRow
      readonly norm: string
      readonly set: Set<string>
      readonly toks: string[]
      prefix: string[]
    }

    const prepared: Prepared[] = list.map((row) => {
      const norm = normalizeText(row.text)
      const set = tokens(row.text)
      return { row, norm, set, toks: [...set], prefix: [] }
    })

    // 桶内 token 频次：越稀有越靠前，进前缀。
    const freq = new Map<string, number>()
    for (const item of prepared) for (const token of item.toks) freq.set(token, (freq.get(token) ?? 0) + 1)
    for (const item of prepared) {
      item.toks.sort((a, b) => (freq.get(a) ?? 0) - (freq.get(b) ?? 0) || (a < b ? -1 : a > b ? 1 : 0))
      const keep = item.toks.length - Math.ceil(gate * item.toks.length) + 1
      item.prefix = item.toks.slice(0, Math.max(1, Math.min(item.toks.length, keep)))
    }

    const clusters: ActiveRow[][] = []
    const index = new Map<string, { item: Prepared; cluster: number }[]>()
    const exact = new Map<string, number>()

    for (const item of prepared) {
      let target: number | undefined
      const exactHit = exact.get(item.norm)
      if (exactHit !== undefined) target = exactHit

      for (const token of item.prefix) {
        const hits = index.get(token)
        if (!hits) continue
        for (const hit of hits) {
          // 已经锁定更早的簇，后面的候选不可能改变结果。
          if (target !== undefined && hit.cluster >= target) continue
          const other = hit.item
          const smaller = Math.min(other.toks.length, item.toks.length)
          const larger = Math.max(other.toks.length, item.toks.length)
          if (smaller < gate * larger) continue
          if (other.norm === item.norm || jaccard(other.set, item.set) >= gate) target = hit.cluster
        }
      }

      const clusterId = target ?? clusters.length
      if (target === undefined) clusters.push([item.row])
      else (clusters[target] as ActiveRow[]).push(item.row)

      for (const token of item.prefix) {
        const entry = { item, cluster: clusterId }
        const hits = index.get(token)
        if (hits) hits.push(entry)
        else index.set(token, [entry])
      }
      if (!exact.has(item.norm)) exact.set(item.norm, clusterId)
    }

    return clusters
  }

  #markMerged(loser: ActiveRow, keeper: ActiveRow): void {
    const now = this.#clock()
    this.#db.transaction(() => {
      this.#db.run(`UPDATE memory_entity SET status = 'merged', updated_at = ? WHERE entity_id = ?`, [
        now,
        loser.entity_id,
      ])
      // 关掉 loser 的活跃版本：否则时间树上留一条 valid_until IS NULL 的悬挂版本，
      // 实体已经 merged，版本却还"活着"，UI 与统计都会对不上。
      this.#db.run(`UPDATE memory_version SET valid_until = ? WHERE entity_id = ? AND valid_until IS NULL`, [
        now,
        loser.entity_id,
      ])
      // 幸存版本的 supersedes 指向被并入的版本，UI 上可以展开"它合并了谁"。
      this.#db.run(
        `UPDATE memory_version SET supersedes = COALESCE(supersedes, ?) WHERE entity_id = ? AND valid_until IS NULL`,
        [loser.entity_id, keeper.entity_id],
      )
    })
    // 合并判决必须写 journal 才能跨设备漫游：否则 B 机冷启动重放时 loser 仍是
    // active，时间树与幸存版本的 supersedes 都对不上（终审 P2-9）。
    void this.#journal
      .append({
        op: 'entity.merge',
        entityId: loser.entity_id,
        mergedInto: keeper.entity_id,
        workspaceId: loser.workspace_id,
        agentId: loser.agent_id,
        at: now,
      })
      .catch((error: unknown) => {
        // T5：写 journal 失败不能 unhandledRejection 终止宿主。合并判决已落 DB，
        // journal 只是漫游用途，失败只上报 onWarn，正确性不受影响。
        this.#onWarn(`合并判决写 journal 失败：${error instanceof Error ? error.message : String(error)}`)
      })
  }

  /** ③：挑出可以修剪的实体 id。 */
  #pickPrune(rows: readonly ActiveRow[], now: number): string[] {
    return rows
      .filter((row) => row.salience < this.#pruneBelow)
      .filter((row) => {
        const lastSeen = row.last_recalled_at > 0 ? row.last_recalled_at : row.updated_at
        return now - lastSeen > this.#pruneAfterMs
      })
      .map((row) => row.entity_id)
  }

  #applyPrune(entityIds: readonly string[], now: number): void {
    this.#db.transaction(() => {
      for (const entityId of entityIds) {
        this.#db.run(`UPDATE memory_entity SET status = 'forgotten', updated_at = ? WHERE entity_id = ?`, [
          now,
          entityId,
        ])
        this.#db.run(
          `UPDATE memory_version SET valid_until = ? WHERE entity_id = ? AND valid_until IS NULL`,
          [now, entityId],
        )
      }
    })
    for (const entityId of entityIds) {
      void this.#journal
        .append({ op: 'memory.forget', entityId, reason: 'consolidate-prune', at: now })
        .catch((error: unknown) => {
          // T5：写 journal 失败不能 unhandledRejection 终止宿主，上报 onWarn 即可。
          this.#onWarn(`修剪写 journal 失败：${error instanceof Error ? error.message : String(error)}`)
        })
    }
  }
}

/** 归一化：NFC + 折叠空白 + 去标点，用于"同一条记忆的不同措辞"归组。 */
export function normalizeText(text: string): string {
  return text
    .normalize('NFC')
    .replace(/[\s\u3000]+/g, ' ')
    .replace(/[，。！？；：、,.!?;:"'`（）()[\]{}]/g, '')
    .trim()
    .toLowerCase()
}

/** 英文按词、中文按字 bigram（与 ScopedQuery 的 tokenize 保持同一套直觉）。 */
export function tokens(text: string): Set<string> {
  const out = new Set<string>()
  const normalized = normalizeText(text)
  for (const word of normalized.match(/[a-z0-9_]+/g) ?? []) out.add(word)
  const cjk = normalized.replace(/[^\u4e00-\u9fff]/g, '')
  for (let i = 0; i < cjk.length - 1; i++) out.add(cjk.slice(i, i + 2))
  return out
}

export function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0
  let intersection = 0
  for (const item of a) if (b.has(item)) intersection++
  return intersection / (a.size + b.size - intersection)
}

/** 幸存者：先看 trust，再看 salience，最后看谁更新（越新越可能是改稿后的版本）。 */
function pickKeeper(cluster: readonly ActiveRow[]): ActiveRow {
  return [...cluster].sort(
    (a, b) => b.trust - a.trust || b.salience - a.salience || b.updated_at - a.updated_at,
  )[0] as ActiveRow
}
