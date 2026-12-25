/**
 * dsh-shared-memories — 恢复引擎
 * ---------------------------------------------------------------------------
 * "开机即还原" 的读半边。顺序不能改：
 *
 *   校验 manifest 逐文件 sha256 → 校验 schema 版本
 *   → 按事件时间回放 journal → PRAGMA integrity_check → ready
 *
 * 任何一步失败 → `degraded`（只读 + 允许重试）。**绝不静默启动**：
 * 半个快照灌进时间树比直接报错危险一万倍，因为用户会以为"记忆在，只是少了点"。
 */

import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { SqlDriver } from '../../shared/types.js'
import type { Journal, JournalRecord } from '../../shared/journal.js'
import { readSchemaVersion, migrate, SCHEMA_VERSION } from '../storage/schema.js'
import { RestoreBarrier, type RestorePhase } from './barrier.js'
import type { GitRunner } from './git.js'
import { readManifest, snapshotIdOf } from './manifest.js'
import { rehydratePersonaFromRepo } from '../prompt/persona-rehydrate.js'
import { rehydrateSkillsFromRepo } from '../prompt/skill-rehydrate.js'
import { rehydrateUserProfilesFromRepo } from '../prompt/user-profile-rehydrate.js'
import { rehydratePersonaIdentitiesFromRepo } from '../prompt/persona-identity-rehydrate.js'
import { STAGE_ORDER, type PitfallStage } from '../memory/pitfall.js'
import { createHash } from 'node:crypto'
import { normalizeRuleCards } from '../../shared/persona-tone.js'

/** 结构化恢复错误：`code` 直接映射成 UI 上的原因。 */
export class RestoreError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly detail?: unknown,
  ) {
    super(message)
    this.name = 'RestoreError'
  }
}

export interface RestoreOutcome {
  readonly status: 'ready' | 'degraded'
  readonly phase: RestorePhase
  readonly code?: string
  readonly snapshotId?: string
  readonly files?: number
  readonly records?: number
  readonly error?: unknown
}

export interface RestoreEngineOptions {
  readonly root: string
  readonly db: SqlDriver
  readonly journal: Journal
  readonly barrier: RestoreBarrier
  readonly git: GitRunner
  readonly timeoutMs?: number
  readonly onWarn?: (message: string) => void
  /** 校验快照哈希时是否允许"没有快照"（全新设备首次启动）。 */
  readonly allowMissingSnapshot?: boolean
}

interface ReplayStats {
  records: number
  entities: number
  versions: number
  closed: number
  merged: number
  forgotten: number
  emotions: number
  quarantined: number
  skills: number
  userProfiles: number
  personaIdentities: number
  personas: number
  pitfalls: number
  purged: number
  deferred: number
  skipped: number
}

/**
 * journal → SQLite 的回放器。
 *
 * 幂等性来源：`INSERT ... ON CONFLICT DO UPDATE` + `valid_until` 直接覆盖。
 * 所以同一个快照回放两次、或者两台设备合并后重复回放，都不会产生脏数据。
 */
export class ReplayApplier {
  readonly #db: SqlDriver

  /**
   * 跨设备同 subject 双建实体的别名映射：两台设备各自为同一
   * (workspace, agent, content_hash) 生成不同的 entityId（uuid），重放时第二条
   * entity.upsert 会撞 uq_entity_identity 唯一索引。这里把「后到的 entityId」映射到
   * 「先落库的规范化 entityId」，后续 version.* 记录引用它时解析回同一个实体，
   * 两条设备线在重放后合并，而不是让重放事务回滚 → 双机 degraded（终审 P1-6）。
   */
  readonly #entityAlias = new Map<string, string>()

  constructor(db: SqlDriver) {
    this.#db = db
  }

  #resolveEntity(entityId: string): string {
    return this.#entityAlias.get(entityId) ?? entityId
  }

  apply(records: readonly JournalRecord[]): ReplayStats {
    const stats: ReplayStats = {
      records: 0,
      entities: 0,
      versions: 0,
      closed: 0,
      merged: 0,
      forgotten: 0,
      emotions: 0,
      quarantined: 0,
      skills: 0,
      userProfiles: 0,
      personaIdentities: 0,
      personas: 0,
      pitfalls: 0,
      purged: 0,
      deferred: 0,
      skipped: 0,
    }
    // v0.4.2 墓碑语义（销毁优先 + 可重建）：按 lc 顺序重放时动态跟踪每个
    // (workspaceId, agentId) 的「当前是否已销毁」。agent.purge 置位；之后若出现新的
    // persona.bind（同名重建），撤销墓碑。
    //
    // 为什么不能像 v0.4.1 那样「预扫最大墓碑 lc + 无条件跳过 lc>墓碑」：
    //   1. 守卫不对称——version.open / close / emotion 没挂守卫，销毁后重建的记忆
    //      journal 是 [entity.upsert(被跳过) → version.open(照常执行)]，version.open 往
    //      不存在的实体下插版本 → 外键炸 → 整个事务回滚 → degraded 只读（评价 1/2
    //      实测 P0-2，本机重启同样中招）。
    //   2. 语义自相矛盾——无条件跳过等于宣布「销毁过的 agentId 永不复用」，与
    //      KNOWN-ISSUES #1「purge 后 realignClock 保护本机新写入」相反。
    // 状态机式重放同时满足两条：销毁前的并发残留写（lc>purge 且无重建信号）被跳过，
    // 销毁后的同名重建（有 persona.bind 重新武装）正常落库、不炸外键。
    const purged = new Map<string, number>()
    const isPurged = (ws: string | undefined, aid: string | undefined, lc: number): boolean => {
      if (ws === undefined || aid === undefined) return false
      const plc = purged.get(`${ws}\u0000${aid}`)
      return plc !== undefined && lc > plc
    }

    this.#db.transaction(() => {
      for (const record of records) {
        stats.records++
        switch (record.op) {
          case 'entity.upsert': {
            // 墓碑优先：销毁之后残留的并发写跳过，否则已销毁 agent 复活（评价一/三）。
            if (isPurged(str(record.workspaceId), str(record.agentId), num(record.lc) ?? 0)) {
              stats.skipped++
              break
            }
            this.#upsertEntity(record)
            stats.entities++
            break
          }
          case 'entity.merge': {
            // 夜间整理把 loser 并入 keeper：这条判决必须跟着漫游，否则换机后
            // 被合并的实体又"活"回来，时间树与幸存版本都对不上（终审 P2-9）。
            if (isPurged(str(record.workspaceId), str(record.agentId), num(record.lc) ?? 0)) {
              stats.skipped++
              break
            }
            const entityId = str(record.entityId)
            const mergedInto = str(record.mergedInto)
            if (!entityId || !mergedInto) {
              stats.skipped++
              break
            }
            const loserId = this.#resolveEntity(entityId)
            const keeperId = this.#resolveEntity(mergedInto)
            this.#run(`UPDATE memory_entity SET status = 'merged', updated_at = ? WHERE entity_id = ?`, [
              record.at,
              loserId,
            ])
            this.#run(`UPDATE memory_version SET valid_until = ? WHERE entity_id = ? AND valid_until IS NULL`, [
              record.at,
              loserId,
            ])
            this.#run(
              `UPDATE memory_version SET supersedes = COALESCE(supersedes, ?) WHERE entity_id = ? AND valid_until IS NULL`,
              [loserId, keeperId],
            )
            stats.merged++
            break
          }
          case 'version.open': {
            // 对称守卫（P0-② 修复）：销毁后残留的 version.open 若照常执行，会在
            // 「实体已被 entity.upsert 跳过」的情况下往不存在的实体下插版本 → 外键
            // 炸 → 整个重放事务回滚 → degraded 只读（评价 1/2 实测的 FK 炸库）。
            if (isPurged(str(record.workspaceId), str(record.agentId), num(record.lc) ?? 0)) {
              stats.skipped++
              break
            }
            this.#openVersion(record)
            stats.versions++
            break
          }
          case 'version.close': {
            if (isPurged(str(record.workspaceId), str(record.agentId), num(record.lc) ?? 0)) {
              stats.skipped++
              break
            }
            const versionId = str(record.versionId)
            const validUntil = num(record.validUntil)
            if (!versionId || validUntil === undefined) {
              stats.skipped++
              break
            }
            this.#run(`UPDATE memory_version SET valid_until = ? WHERE version_id = ?`, [
              validUntil,
              versionId,
            ])
            stats.closed++
            break
          }
          case 'version.emotion': {
            // 对称守卫：销毁后残留的情感纠错照常执行只会 UPDATE 一个已删版本（0 行），
            // 无害，但为了和 version.open/close 一致、避免任何「写已销毁 agent」的路径，
            // 统一跳过。
            if (isPurged(str(record.workspaceId), str(record.agentId), num(record.lc) ?? 0)) {
              stats.skipped++
              break
            }
            // 情感纠错（P1-E）：必须跟着漫游，否则 A 机改的情感在 B 机冷启动后被
            // journal 回放吞掉、标签回到旧值。COALESCE 语义与写入端一致：subject/
            // trigger/intensity 为 null 表示"不覆盖，保留原值"，避免回放时误清空。
            const versionId = str(record.versionId)
            if (!versionId) {
              stats.skipped++
              break
            }
            this.#run(
              `UPDATE memory_version
                  SET emo_label = ?, emo_subject = COALESCE(?, emo_subject),
                      emo_trigger = COALESCE(?, emo_trigger),
                      emo_intensity = COALESCE(?, emo_intensity),
                      emo_confidence = ?
                WHERE version_id = ?`,
              [
                str(record.label) ?? null,
                (record.subject ?? null) as string | null,
                (record.trigger ?? null) as string | null,
                (record.intensity ?? null) as number | null,
                num(record.confidence) ?? 1,
                versionId,
              ],
            )
            stats.emotions++
            break
          }
          case 'memory.forget': {
            const rawEntityId = str(record.entityId)
            if (!rawEntityId) {
              stats.skipped++
              break
            }
            const entityId = this.#resolveEntity(rawEntityId)
            this.#run(`UPDATE memory_entity SET status = 'forgotten', updated_at = ? WHERE entity_id = ?`, [
              record.at,
              entityId,
            ])
            stats.forgotten++
            break
          }
          case 'quarantine.add': {
            if (isPurged(str(record.workspaceId), str(record.agentId), num(record.lc) ?? 0)) {
              stats.skipped++
              break
            }
            // 隔离条目必须跟着漫游：换台机器后，"这条被拦过"同样要可见。
            // 之前这里落到 default 只统计数量，结果 B 机隔离区凭空清空 ——
            // 拦截记录消失，比拦截本身失败更难排查。
            const quarantineId = str(record.quarantineId)
            const workspaceId = str(record.workspaceId)
            const agentId = str(record.agentId)
            if (!quarantineId || !workspaceId || !agentId) {
              stats.skipped++
              break
            }
            this.#run(
              `INSERT INTO quarantine (quarantine_id, workspace_id, agent_id, payload, reason, score, status, created_at)
               VALUES (?,?,?,?,?,?,?,?)
               ON CONFLICT(quarantine_id) DO NOTHING`,
              [
                quarantineId,
                workspaceId,
                agentId,
                JSON.stringify({
                  text: str(record.text) ?? '',
                  kind: str(record.kind) ?? 'fact',
                  source: str(record.source) ?? 'external',
                  subjectKey: str(record.subjectKey) ?? null,
                  emotion: record.emotion ?? null,
                }),
                str(record.reason) ?? '',
                num(record.score) ?? 0,
                'pending',
                num(record.at) ?? Date.now(),
              ],
            )
            stats.quarantined++
            break
          }
          case 'quarantine.approve':
          case 'quarantine.destroy': {
            if (isPurged(str(record.workspaceId), str(record.agentId), num(record.lc) ?? 0)) {
              stats.skipped++
              break
            }
            // 裁决结果必须跨设备漫游：A 机洗白/销毁了某条隔离记录，B 机重放后不能还停在 pending。
            const quarantineId = str(record.quarantineId)
            const workspaceId = str(record.workspaceId)
            const agentId = str(record.agentId)
            if (!quarantineId || !workspaceId || !agentId) {
              stats.skipped++
              break
            }
            this.#run(
              `UPDATE quarantine SET status = ? WHERE quarantine_id = ? AND workspace_id = ? AND agent_id = ?`,
              [record.op === 'quarantine.approve' ? 'approved' : 'destroyed', quarantineId, workspaceId, agentId],
            )
            break
          }
          case 'skill.bind': {
            if (isPurged(str(record.workspaceId), str(record.agentId), num(record.lc) ?? 0)) {
              stats.skipped++
              break
            }
            // 技能绑定必须跟着漫游：A 挂了 code-exec，B 开机就得有。
            // 只落 SQLite 不重放 = "换机后模型突然不会它本来会的事"，且无报错。
            const agentId = str(record.agentId)
            const workspaceId = str(record.workspaceId)
            const skillId = str(record.skillId)
            if (!agentId || !workspaceId || !skillId) {
              stats.skipped++
              break
            }
            this.#run(
              `INSERT INTO agent_skill (agent_id, workspace_id, skill_id, version, enabled, config, granted_by, updated_at)
               VALUES (?,?,?,?,?,?,?,?)
               ON CONFLICT(agent_id, workspace_id, skill_id) DO UPDATE SET
                 version    = excluded.version,
                 enabled    = excluded.enabled,
                 config     = excluded.config,
                 granted_by = excluded.granted_by,
                 updated_at = MAX(agent_skill.updated_at, excluded.updated_at)`,
              [
                agentId,
                workspaceId,
                skillId,
                str(record.version) ?? '',
                record.enabled === false ? 0 : 1,
                JSON.stringify(record.config ?? {}),
                str(record.grantedBy) ?? 'user',
                num(record.at) ?? Date.now(),
              ],
            )
            // 重新挂载 = 新的一生：撤掉墓碑，否则换机重放后本机永远不许再挂它。
            this.#run(
              `DELETE FROM skill_tombstone WHERE workspace_id = ? AND agent_id = ? AND skill_id = ?`,
              [workspaceId, agentId, skillId],
            )
            stats.skills++
            break
          }
          case 'skill.unbind': {
            if (isPurged(str(record.workspaceId), str(record.agentId), num(record.lc) ?? 0)) {
              stats.skipped++
              break
            }
            const agentId = str(record.agentId)
            const workspaceId = str(record.workspaceId)
            const skillId = str(record.skillId)
            if (!agentId || !workspaceId || !skillId) {
              stats.skipped++
              break
            }
            this.#run(
              `DELETE FROM agent_skill WHERE workspace_id = ? AND agent_id = ? AND skill_id = ?`,
              [workspaceId, agentId, skillId],
            )
            // 删除留痕（v0.6.7，S6）：只删有效行 = 抹掉"曾经挂过"的证据，
            // 之后任何还带着它的旧快照都能把它插回来。墓碑按事件时间盖章。
            this.#run(
              `INSERT INTO skill_tombstone (workspace_id, agent_id, skill_id, at) VALUES (?,?,?,?)
               ON CONFLICT(workspace_id, agent_id, skill_id) DO UPDATE SET
                 at = MAX(skill_tombstone.at, excluded.at)`,
              [workspaceId, agentId, skillId, num(record.at) ?? Date.now()],
            )
            stats.skills++
            break
          }
          case 'persona.bind': {
            // 同名重建信号：agent.purge 之后出现新的 persona.bind，说明用户销毁后又
            // 重建了这个 agentId。撤销墓碑，让后续 entity.upsert / version.* 正常重放
            //（否则等于"销毁过的 agentId 永不复用"，与 KNOWN-ISSUES #1 的承诺相反）。
            const bindWs = str(record.workspaceId)
            const bindAid = str(record.agentId)
            const bindLc = num(record.lc) ?? 0
            // 墓碑可能以 personaId（purge 侧解析后的人格的 id）或 sessionId（persona.bind
            // 的 agent_id）为键——两套 id 空间并存，重建信号必须两个都撤销，否则
            // 「销毁 → 同名重建」在真实宿主里会漏掉墓碑、新记忆仍被跳过。
            for (const key of [bindAid, str(record.personaId)]) {
              if (key && isPurged(bindWs, key, bindLc)) {
                purged.delete(`${bindWs}\u0000${key}`)
              }
              // 重建 = 墓碑作废，否则回灌会一直拿"销毁时刻"挡住重建后的状态。
              if (key) {
                this.#run(
                  `DELETE FROM agent_tombstone WHERE workspace_id = ? AND agent_id = ?`,
                  [bindWs, key],
                )
              }
            }
            // 会话 → 人格 绑定：这一条掉了，新会话在恢复后的机器上又变成"新人格"，
            // 表现就是"人格与记忆都在，但新建会话读不到"。
            const identityAgent = str(record.agentId)
            const workspaceId = str(record.workspaceId)
            const personaId = str(record.personaId)
            if (!identityAgent || !workspaceId || !personaId) {
              stats.skipped++
              break
            }
            const at = num(record.at) ?? Date.now()
            this.#run(
              `INSERT INTO persona_identity (agent_id, workspace_id, persona_id, bound_at, last_seen_at)
               VALUES (?,?,?,?,?)
               ON CONFLICT(agent_id) DO UPDATE SET
                 workspace_id = excluded.workspace_id,
                 persona_id   = excluded.persona_id,
                 last_seen_at = MAX(persona_identity.last_seen_at, excluded.last_seen_at)`,
              [identityAgent, workspaceId, personaId, at, at],
            )
            stats.personaIdentities++
            break
          }
          case 'persona.update': {
            if (isPurged(str(record.workspaceId), str(record.agentId), num(record.lc) ?? 0)) {
              stats.skipped++
              break
            }
            // 人格内容（名字/年龄/特质/基线哈希）也必须 journal 化：否则两台设备
            // 并发改人格时，state/persona-identity 快照文件 Last-Write-Wins，后快照的
            // 覆盖先快照的，丢失更新。这里按 journal 因果顺序（lc 优先）重放，后写的
            // 覆盖先写的，跨设备合并后两边的编辑都能按序收敛。
            const agentId = str(record.agentId)
            const workspaceId = str(record.workspaceId)
            if (!agentId || !workspaceId) {
              stats.skipped++
              break
            }
            const at = num(record.at) ?? Date.now()
            // 旧版本写的 persona.update 没有 ruleCards 字段：传 null，SQL 里用 COALESCE
            // 保留库里已有的卡片，不能因为回放一条老事件把用户插的卡片清空。
            const rawCards = str(record.ruleCards)
            const ruleCards = rawCards === undefined ? null : JSON.stringify(normalizeRuleCards(rawCards))
            this.#run(
              `INSERT INTO persona_state (agent_id, workspace_id, name, age, traits, baseline_hash, updated_at, rule_cards)
               VALUES (?,?,?,?,?,?,?,COALESCE(?, '[]'))
               ON CONFLICT(agent_id, workspace_id) DO UPDATE SET
                 name = excluded.name, age = excluded.age, traits = excluded.traits,
                 baseline_hash = excluded.baseline_hash, updated_at = excluded.updated_at,
                 rule_cards = COALESCE(?, persona_state.rule_cards)`,
              [
                agentId,
                workspaceId,
                str(record.name) ?? agentId,
                num(record.age) ?? 10,
                str(record.traits) ?? '{}',
                str(record.baselineHash) ?? '',
                at,
                ruleCards,
                ruleCards,
              ],
            )
            stats.personas++
            break
          }
          case 'user_profile.set': {
            // 用户画像必须跟着漫游：换台机器开机，它得记得对面是谁。
            // 这一条如果掉了，表现出来不是报错，而是"模型开始管用户叫另一个人名"。
            const workspaceId = str(record.workspaceId)
            if (!workspaceId) {
              stats.skipped++
              break
            }
            this.#run(
              `INSERT INTO user_profile (workspace_id, display_name, preferred_address, notes, updated_at, updated_by)
               VALUES (?,?,?,?,?,?)
               ON CONFLICT(workspace_id) DO UPDATE SET
                 display_name      = excluded.display_name,
                 preferred_address = excluded.preferred_address,
                 notes             = excluded.notes,
                 updated_at        = MAX(user_profile.updated_at, excluded.updated_at),
                 updated_by        = excluded.updated_by`,
              [
                workspaceId,
                str(record.displayName) ?? '',
                str(record.preferredAddress) ?? '',
                str(record.notes) ?? '',
                num(record.at) ?? Date.now(),
                str(record.updatedBy) ?? 'snapshot',
              ],
            )
            stats.userProfiles++
            break
          }
          case 'pitfall.record': {
            // V62-04：新建坑跨设备漫游。只带「创建字段」，occurrences 是本地统计，
            // stage/lesson/pattern/rule 由 pitfall.promote 事件升格，这里不碰。
            // 墓碑优先：销毁之后残留的并发坑跳过，否则已销毁 agent 的坑复活（T6）。
            if (isPurged(str(record.workspaceId), str(record.agentId), num(record.lc) ?? 0)) {
              stats.skipped++
              break
            }
            const pitfallId = str(record.pitfallId)
            const workspaceId = str(record.workspaceId)
            const agentId = str(record.agentId)
            if (!pitfallId || !workspaceId || !agentId) {
              stats.skipped++
              break
            }
            const at = num(record.at) ?? Date.now()
            this.#run(
              `INSERT INTO pitfall (pitfall_id, workspace_id, agent_id, observation, lesson, pattern, rule,
                                    stage, confirmed, occurrences, created_at, updated_at)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
               ON CONFLICT(pitfall_id) DO NOTHING`,
              [
                pitfallId,
                workspaceId,
                agentId,
                str(record.observation) ?? '',
                '',
                '',
                '',
                'observation',
                0,
                1,
                at,
                at,
              ],
            )
            stats.pitfalls++
            break
          }
          case 'pitfall.promote': {
            // V62-04：升格跨设备漫游。promote 只升不降（STAGE_ORDER），跨设备并发
            // confirm 同一个坑时，重放按 lc 顺序，后到但 stage 更低的 promote 不能
            // 倒退已确认的 rule/pattern——否则 rule 会退出 System Prompt。
            // 墓碑优先：销毁之后的残留升格跳过，与 pitfall.record 对齐（T6）。
            if (isPurged(str(record.workspaceId), str(record.agentId), num(record.lc) ?? 0)) {
              stats.skipped++
              break
            }
            const pitfallId = str(record.pitfallId)
            const workspaceId = str(record.workspaceId)
            const agentId = str(record.agentId)
            if (!pitfallId || !workspaceId || !agentId) {
              stats.skipped++
              break
            }
            const at = num(record.at) ?? Date.now()
            const current = this.#db.one<{ stage: string }>('SELECT stage FROM pitfall WHERE pitfall_id = ?', [pitfallId])
            if (!current) {
              // 行还不存在（record 事件尚未重放到，或孤儿 promote）——不创建半行。
              stats.skipped++
              break
            }
            const incoming = (str(record.stage) ?? 'observation') as PitfallStage
            const incomingOrder = STAGE_ORDER.indexOf(incoming)
            const currentOrder = STAGE_ORDER.indexOf(current.stage as PitfallStage)
            if (incomingOrder > currentOrder) {
              const confirmed = incoming === 'rule' || incoming === 'pattern' ? 1 : 0
              this.#run(
                `UPDATE pitfall SET stage = ?, lesson = ?, pattern = ?, rule = ?, confirmed = ?,
                                    updated_at = MAX(updated_at, ?)
                 WHERE pitfall_id = ?`,
                [
                  incoming,
                  str(record.lesson) ?? '',
                  str(record.pattern) ?? '',
                  str(record.rule) ?? '',
                  confirmed,
                  at,
                  pitfallId,
                ],
              )
            }
            stats.pitfalls++
            break
          }
          case 'agent.purge': {
            // 墓碑：某台机器上"彻底销毁"了一个 Agent。
            // 这条必须让旧快照 replay 时也执行，否则换台机器恢复一次，
            // 被销毁的人就带着记忆复活了——那比不能删更糟。
            const workspaceId = str(record.workspaceId)
            const agentId = str(record.agentId)
            if (workspaceId === undefined || agentId === undefined) {
              stats.skipped++
              break
            }
            // 置位墓碑：之后该 agent 的并发残留写（lc>此值）跳过，直到出现新的
            // persona.bind 撤销。用当前 purge 的 lc（不是"最大 lc"预扫），配合状态机
            // 式 isPurged 判断，支持「销毁 → 同名重建 → 再销毁」的完整生命周期。
            purged.set(`${workspaceId}\u0000${agentId}`, num(record.lc) ?? 0)
            // 落库一份（v0.6.7，外部报告 S5）：内存里的 purged 只约束重放本身，
            // 四条状态回灌拿不到它。墓碑落库后，回灌才能判"这份快照是销毁之前拍的"。
            this.#run(
              `INSERT INTO agent_tombstone (workspace_id, agent_id, at, lc) VALUES (?,?,?,?)
               ON CONFLICT(workspace_id, agent_id) DO UPDATE SET
                 at = MAX(agent_tombstone.at, excluded.at),
                 lc = MAX(agent_tombstone.lc, excluded.lc)`,
              [workspaceId, agentId, num(record.at) ?? Date.now(), num(record.lc) ?? 0],
            )
            this.#run(
              'DELETE FROM memory_version WHERE entity_id IN (SELECT entity_id FROM memory_entity WHERE workspace_id = ? AND agent_id = ?)',
              [workspaceId, agentId],
            )
            this.#run('DELETE FROM memory_entity WHERE workspace_id = ? AND agent_id = ?', [workspaceId, agentId])
            this.#run('DELETE FROM pitfall WHERE workspace_id = ? AND agent_id = ?', [workspaceId, agentId])
            this.#run('DELETE FROM quarantine WHERE workspace_id = ? AND agent_id = ?', [workspaceId, agentId])
            this.#run('DELETE FROM persona_state WHERE workspace_id = ? AND agent_id = ?', [workspaceId, agentId])
            this.#run('DELETE FROM persona_identity WHERE workspace_id = ? AND agent_id = ?', [workspaceId, agentId])
            // 别的会话若把这个人格当 persona_id 绑定，重放时也要断开：
            // 否则墓碑执行完，绑定还在，下一个会话又顺着它把"这个人"认回来。
            this.#run('DELETE FROM persona_identity WHERE workspace_id = ? AND persona_id = ?', [workspaceId, agentId])
            this.#run('DELETE FROM agent_skill WHERE workspace_id = ? AND agent_id = ?', [workspaceId, agentId])
            // 墓碑重放要连提炼水位一起清：否则重放后"已记过"的水位还在，
            // 复活的会话再也不会被自动提炼。
            this.#run(
              'DELETE FROM distill_cursor WHERE session_id IN (SELECT session_id FROM session_policy WHERE workspace_id = ? AND agent_id = ?)',
              [workspaceId, agentId],
            )
            this.#run('DELETE FROM session_policy WHERE workspace_id = ? AND agent_id = ?', [workspaceId, agentId])
            stats.purged++
            break
          }
          default: {
            // persona.shift / pitfall.promote 由各自模块消费（它们本来就把状态
            // 落在 persona/*.json、pitfalls 表里，恢复阶段单独回灌）。
            // 这里只统计数量，保证"没有悄悄丢掉日志"这件事可观测。
            stats.deferred++
            break
          }
        }
      }
    })
    return stats
  }

  /**
   * 唯一的写入口：把 `undefined` 折成 `null` 再交给 sqlite。
   *
   * node:sqlite 的绑定器认字符串/数字/null/Buffer，唯独不认 `undefined`——
   * 一个可选字段（典型是 emotion 的五个子字段、deviceId）在 journal 里没写，
   * `str()` 返回 undefined，整条 INSERT 就抛 "Provided value cannot be bound to
   * SQLite parameter N"。而这里跑在 `restoreOnBoot` 的重放事务里，抛一次 = 全局
   * degraded = 整个插件只读：用户看到的是"策略写入失败""记忆根本存不进去"，
   * 根因却是某条历史记录少了一个字段。宁可在这一层兜住，也不让启动变只读。
   */
  #run(sql: string, params: readonly unknown[] = []): void {
    this.#db.run(
      sql,
      params.map((value) => (value === undefined ? null : value)),
    )
  }

  #upsertEntity(record: JournalRecord): void {
    const entityId = str(record.entityId)
    if (!entityId) return
    const workspaceId = str(record.workspaceId) ?? ''
    const agentId = str(record.agentId) ?? ''
    const kind = str(record.kind) ?? 'fact'
    const subjectKey = str(record.subjectKey) ?? ''
    const canonical = str(record.canonical) ?? ''
    const salience = num(record.salience) ?? 0.5
    const trust = num(record.trust) ?? 0.6
    const status = str(record.status) ?? 'active'
    // 指纹在写入侧算好；这里用 entityId 兜底，保证 NOT NULL 约束不炸。
    const contentHash = str(record.contentHash) ?? entityId
    const device = str(record.deviceId) ?? record.device
    // D-18/D-30：复现计数随 journal 漫游；旧记录无此字段时回退 1（老 journal 重放后 rc 归 1 是已知边界）。
    const reinforce = num(record.reinforceCount) ?? 1

    // P1-6：跨设备同 subject 双建实体。两台设备各自为同一 (workspace, agent, content_hash)
    // 生成不同的 entityId（uuid），第二条 INSERT 若只写 `ON CONFLICT(entity_id)` 会撞
    // uq_entity_identity 唯一索引（冲突目标是三元组，不是主键 entity_id）→ 约束冲突异常 →
    // 整个重放事务回滚 → 双机 degraded，且每次重试再炸。这里先查规范化实体：已存在则把
    // 当前 entityId 记入别名映射，后续 version.* 记录引用它时解析回先落库的实体，
    // 两条设备线在重放后合并到同一个实体，而不是互相撞索引。
    const existing = this.#db.one<{ entity_id: string }>(
      `SELECT entity_id FROM memory_entity WHERE workspace_id = ? AND agent_id = ? AND content_hash = ?`,
      [workspaceId, agentId, contentHash],
    )

    if (existing && existing.entity_id !== entityId) {
      this.#entityAlias.set(entityId, existing.entity_id)
      // 合并到已有实体：内容取后写的（重放按 lc 因果序，后到的是更新）。
      this.#run(
        `UPDATE memory_entity SET
           canonical = ?, salience = ?, trust = ?, status = ?, updated_at = ?,
           reinforce_count = MAX(reinforce_count, ?)
         WHERE entity_id = ?`,
        [canonical, salience, trust, status, record.at, reinforce, existing.entity_id],
      )
      return
    }

    if (!existing) {
      // D-01 防御：旧 journal 的 entity.upsert 不写 contentHash，重放侧 contentHash 兜底成
      // entityId，三元组查询（workspace+agent+entityId）不命中本机 db 里「真实指纹」的实体。
      // 这里再按主键 entity_id 兜底查一次：命中说明是同一条实体的旧 journal 重放，走 UPDATE
      // 幂等，而不是 INSERT 撞主键让整个重放事务回滚 degraded。
      const byPk = this.#db.one<{ entity_id: string }>(
        `SELECT entity_id FROM memory_entity WHERE entity_id = ?`,
        [entityId],
      )
      if (byPk) {
        this.#run(
          `UPDATE memory_entity SET
             canonical = ?, salience = ?, trust = ?, status = ?, updated_at = ?,
             reinforce_count = MAX(reinforce_count, ?)
           WHERE entity_id = ?`,
          [canonical, salience, trust, status, record.at, reinforce, entityId],
        )
        return
      }
    }

    this.#run(
      `INSERT INTO memory_entity (
         entity_id, workspace_id, agent_id, kind, subject_key, canonical,
         salience, trust, status, content_hash, created_at, updated_at, device_id, reinforce_count
       ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(workspace_id, agent_id, content_hash) DO UPDATE SET
         canonical = excluded.canonical,
         salience  = excluded.salience,
         trust     = excluded.trust,
         status    = excluded.status,
         updated_at = excluded.updated_at,
         reinforce_count = MAX(memory_entity.reinforce_count, excluded.reinforce_count)`,
      [
        entityId,
        workspaceId,
        agentId,
        kind,
        subjectKey,
        canonical,
        salience,
        trust,
        status,
        contentHash,
        record.at,
        record.at,
        device,
        reinforce,
      ],
    )
  }

  #openVersion(record: JournalRecord): void {
    const versionId = str(record.versionId)
    const rawEntityId = str(record.entityId)
    if (!versionId || !rawEntityId) return
    // P1-6：entity.upsert 已把「跨设备同 subject 双建」的 entityId 记入别名映射，
    // 这里解析回先落库的规范化实体，version 挂在合并后的实体下，不炸外键。
    const entityId = this.#resolveEntity(rawEntityId)
    const emotion = record.emotion as
      | { subject?: unknown; trigger?: unknown; label?: unknown; intensity?: unknown; confidence?: unknown }
      | null
      | undefined

    // 活跃版本唯一（`uq_version_active ... WHERE valid_until IS NULL`）。
    // 正常写入会先写一条 `version.close`，但 journal 里可能出现"连续两次 open、
    // 中间没有 close"（早期版本的写入侧、或某次崩在半路）。重放时若不先关旧版本，
    // 第二条 INSERT 直接撞唯一索引 → 整个恢复 degraded → 插件变只读。
    // 语义上这样做也是对的：同一实体在时间线上只能有一个"当前版本"。
    const validFrom = num(record.validFrom) ?? record.at
    if (record.validUntil === null || record.validUntil === undefined) {
      this.#run(
        `UPDATE memory_version SET valid_until = ?
         WHERE entity_id = ? AND valid_until IS NULL AND version_id <> ?`,
        [validFrom, entityId, versionId],
      )
    }

    this.#run(
      `INSERT INTO memory_version (
         version_id, entity_id, seq, valid_from, valid_until, text,
         emo_subject, emo_trigger, emo_label, emo_intensity, emo_confidence,
         distill_status, distill_model, supersedes, author, device_id, created_at
       ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(version_id) DO UPDATE SET
         valid_from  = excluded.valid_from,
         valid_until = excluded.valid_until,
         text        = excluded.text,
         emo_subject = excluded.emo_subject,
         emo_trigger = excluded.emo_trigger,
         emo_label   = excluded.emo_label,
         emo_intensity = excluded.emo_intensity,
         emo_confidence = excluded.emo_confidence`,
      [
        versionId,
        entityId,
        num(record.seq) ?? 0,
        num(record.validFrom) ?? record.at,
        num(record.validUntil) ?? null,
        str(record.text) ?? '',
        str(emotion?.subject),
        str(emotion?.trigger),
        str(emotion?.label),
        num(emotion?.intensity),
        num(emotion?.confidence),
        str(record.distillStatus) ?? 'raw',
        str(record.distillModel),
        str(record.supersedes),
        str(record.author) ?? 'agent',
        str(record.deviceId) ?? record.device,
        record.at,
      ],
    )
  }
}

/**
 * 并发写冲突检测（v0.4 改造 4）。
 *
 * journal 是设备分片 append-only 的 CRDT，不同设备写不同文件天然无「写冲突」；真正的
 * 「冲突」是同一语义目标（同一实体/人格/技能/工作区画像）被两个以上设备在重叠时间窗
 * 内并发改成不同值——重放按 lc 收敛成 LWW，后写的静默覆盖先写的。
 *
 * 这里不阻止并发（无感换机以串行交接为主，加 leader election 代价过高），只把「并发
 * 覆盖」检测出来提示用户，避免静默丢编辑。每设备只取最新一条（同设备连续写是正常追
 * 加，不算并发）。
 */
export class RestoreEngine {
  readonly #root: string
  readonly #db: SqlDriver
  readonly #journal: Journal
  readonly #barrier: RestoreBarrier
  readonly #git: GitRunner
  readonly #timeoutMs: number
  readonly #onWarn: (message: string) => void
  readonly #allowMissingSnapshot: boolean

  #lastOutcome: RestoreOutcome | undefined
  constructor(options: RestoreEngineOptions) {
    this.#root = options.root
    this.#db = options.db
    this.#journal = options.journal
    this.#barrier = options.barrier
    this.#git = options.git
    this.#timeoutMs = options.timeoutMs ?? 30_000
    this.#onWarn = options.onWarn ?? (() => {})
    this.#allowMissingSnapshot = options.allowMissingSnapshot ?? true
  }

  get lastOutcome(): RestoreOutcome | undefined {
    return this.#lastOutcome
  }

  /**
   * 启动恢复。**不抛异常**：失败已经被翻译成 degraded 状态，
   * 调用方（index.ts）只需要读 outcome 决定要不要在 UI 上挂黄条。
   */
  async restoreOnBoot(): Promise<RestoreOutcome> {
    try {
      this.#barrier.transition('pulling')
      this.#barrier.transition('verifying')
      const verified = await this.verifyAndReplay()

      this.#barrier.transition('replaying')
      await this.#integrityCheck()

      this.#barrier.markReady()
      const outcome: RestoreOutcome = {
        status: 'ready',
        phase: this.#barrier.phase,
        snapshotId: verified.snapshotId,
        files: verified.files,
        records: verified.records,
      }
      this.#lastOutcome = outcome
      return outcome
    } catch (error) {
      const code = error instanceof RestoreError ? error.code : 'restore-unexpected'
      this.#onWarn(`恢复失败，进入只读降级：${describe(error)}`)
      this.#barrier.fail(code, error)
      const outcome: RestoreOutcome = {
        status: 'degraded',
        phase: this.#barrier.phase,
        code,
        error,
      }
      this.#lastOutcome = outcome
      return outcome
    }
  }

  /**
   * 校验 + 回放（幂等，可反复调用）。
   *
   * 内部会推进 `verifying → replaying`，方便上层单独复用（例如"手动重试恢复"）。
   */
  async verifyAndReplay(): Promise<{ snapshotId?: string; files: number; records: number }> {
    const verified = await this.#verifySnapshotHashes()
    this.#verifySchema()

    // 全量重放：memory.db 不进 git 快照（只同步 journal + state + persona），
    // 本机 memory.db 必须靠 journal 逐条重放重建，不能按水位跳过——
    // 否则跨设备时本机会漏掉"快照之后、本机停机前"其它设备写的事件。
    const records = await this.#journal.readMerged()
    const applier = new ReplayApplier(this.#db)
    const stats = applier.apply(records)

    // 多智能体：记忆由 journal 重放，人格由 persona/*.json + state/agents.json 回灌。
    // 少了这一步，设备 B 开机后"记忆都在，但 Agent 下拉框是空的"。
    const personas = await rehydratePersonaFromRepo({
      db: this.#db,
      root: this.#root,
      onWarn: this.#onWarn,
      capturedAt: verified.createdAt,
      purgedAt: (ws, aid) => this.#purgeAt(ws, aid),
    })
    if (personas.agents > 0) {
      this.#onWarn(`人格回灌：${personas.agents} 个 Agent / ${personas.personas} 条工作区人格`)
    }

    // 技能回灌：走 state/skills.json（对齐语义），journal 里的 skill.* 事件已在上
    // 面重放过了 —— 两条路径都保留，因为老快照可能没有 skills.json，而新设备
    // 可能只拿到了 journal。present=false 时这里什么都不做。
    const skills = await rehydrateSkillsFromRepo({
      db: this.#db,
      root: this.#root,
      onWarn: this.#onWarn,
      capturedAt: verified.createdAt,
    })

    // 用户画像回灌：走 state/user-profile.json。同样是对齐语义——
    // 文件里有的工作区照抄，没有的工作区保持本机现状（老快照不许清空画像）。
    const profiles = await rehydrateUserProfilesFromRepo({
      db: this.#db,
      root: this.#root,
      onWarn: this.#onWarn,
      capturedAt: verified.createdAt,
    })
    if (profiles.present) {
      this.#onWarn(`用户画像回灌：${profiles.profiles} 个工作区`)
    }

    // 身份绑定回灌：走 state/persona-identity.json。
    // 顺序放在最后：它不依赖人格数据，但必须晚于人格回灌，这样"新会话继承谁"
    // 拿到的是恢复后的人格 id，而不是本机残留的旧 id。
    const identities = await rehydratePersonaIdentitiesFromRepo({
      db: this.#db,
      root: this.#root,
      onWarn: this.#onWarn,
      capturedAt: verified.createdAt,
      purgedAt: (ws, aid) => this.#purgeAt(ws, aid),
    })
    if (identities.present) {
      this.#onWarn(`身份绑定回灌：${identities.identities} 个会话`)
    }
    const skippedCold = personas.skipped + skills.skipped + identities.skipped
    if (skippedCold > 0) {
      // 守卫拒绝是静默的，但"静默"不等于"不可见"：打一行总数，
      // 出事时能靠日志确认是守卫拦下的，而不是数据丢了（v0.6.7，S4）。
      this.#onWarn(`回灌跳过 ${skippedCold} 行：快照早于销毁墓碑或本机更新，已保留本机数据`)
    }

    await this.#journal.open()
    return { snapshotId: verified.snapshotId, files: verified.files, records: stats.records }
  }

  /** 用户点"重试"：从 degraded 拨回 pulling 再跑一遍。 */
  async retry(): Promise<RestoreOutcome> {
    if (this.#barrier.phase === 'degraded') {
      this.#barrier.transition('pulling')
    } else if (this.#barrier.phase === 'ready') {
      this.#barrier.transition('pulling')
    }
    return this.restoreOnBoot()
  }

  // ── 内部 ────────────────────────────────────────────────────────────────

  /**
   * 逐文件校验 sha256。
   *
   * 没有快照时：如果允许缺失（全新设备第一次开机）就直接过；
   * 否则抛 `snapshot-missing`——"我明明应该有历史，但一份都没有"是危险信号。
   */
  /**
   * 自愈辅助：从 git HEAD（最新快照提交）恢复工作区里的单个文件。
   * 校验失败时先试一次，git 里有干净副本就能救回，避免"截断成 0 字节"这种
   * 可恢复损坏直接降级只读（评价 2 实测新发现）。
   */
  async #selfHealFile(path: string): Promise<boolean> {
    try {
      const checkout = await this.#git.run(['checkout', 'HEAD', '--', path], {
        timeoutMs: this.#timeoutMs,
      })
      return checkout.code === 0
    } catch {
      return false
    }
  }

  /** 工作区同路径文件的 sha256 是否与清单记录一致（用于「清单超前于提交」的判定）。 */
  async #workspaceMatches(path: string, expected: string): Promise<boolean> {
    try {
      const bytes = await readFile(join(this.#root, path))
      return createHash('sha256').update(bytes).digest('hex') === expected
    } catch {
      return false
    }
  }

  async #verifySnapshotHashes(): Promise<{ snapshotId?: string; files: number; createdAt?: number }> {
    const snapshotId = await this.#latestSnapshotId()
    if (!snapshotId) {
      if (this.#allowMissingSnapshot) {
        this.#onWarn('未发现任何快照清单，按首次启动处理')
        return { files: 0, createdAt: undefined }
      }
      throw new RestoreError('snapshot-missing', '仓库里没有任何快照清单')
    }

    const manifest = await readManifest(this.#root, snapshotId)
    // 校验基准是「快照提交里的内容」，不是工作区文件。
    //
    // 工作区在快照之后还会继续写（journal 追加、state/*.json 重写、purge 删行），
    // 这是正常前进；拿工作区去比 manifest 必然对不上——真机表现为「快照之后只要
    // 写过东西，下次重启就判 snapshot-corrupt 并整机降级只读」，把正常重启误杀。
    //
    // 要防的威胁是「快照本身被改」：远端被投毒、历史被改写、坏提交。读 git 对象
    // （tag `snap/<id>` 指向的快照提交）再算 sha256，能抓到篡改，又不受工作区前进影响。
    const ref = `snap/${snapshotId}`
    // 历史压缩（`npm run compact`）会把旧的 snap/* 标签一并删掉，清单目录却还在。
    // 这时 `git show ref:path` 必然失败，旧代码会判 snapshot-corrupt 整机降级只读——
    // 明明只是校验基准被自己删了，不是数据坏了。先探测 ref 是否存在，不存在就跳过校验。
    const probe = await this.#git.run(['rev-parse', '--verify', '--quiet', ref], {
      timeoutMs: this.#timeoutMs,
    })
    if (probe.code !== 0) {
      this.#onWarn(
        `快照 ${snapshotId} 的 git 引用已随历史压缩移除，跳过完整性校验（工作区数据仍按清单重放）`,
      )
      return { snapshotId, files: 0, createdAt: manifest.createdAt }
    }
    let checked = 0
    for (const entry of manifest.files) {
      // P1-7：用 runRaw 拿原始字节再算 sha256。旧代码走 run()（stdout 被 String() 转成
      // utf8）+ Buffer.from(stdout,'utf8') 二次往返，二进制文件（被快照进去的附件、压缩
      // 文件）会算错哈希 → 误判 snapshot-corrupt 整机降级；超过 8MB 更会 maxBuffer 超限。
      // runRaw 用 encoding:buffer + 256MB 上限，字节不丢。测试 runner 没实现 runRaw 时
      // 回退到 run()，行为与旧版一致。
      const show = this.#git.runRaw
        ? await this.#git.runRaw(['show', `${ref}:${entry.path}`], { timeoutMs: this.#timeoutMs })
        : await this.#git.run(['show', `${ref}:${entry.path}`], { timeoutMs: this.#timeoutMs })
      if (show.code !== 0) {
        // 清单超前于提交：v0.5.8 及更早的 snapshot 把「capture 之后消失 / 被 exclude
        // 挡住」的文件也写进了清单，提交里却没有它。这种条目不该判死——工作区里同一
        // 路径的内容如果与清单哈希一致，重放读到的数据就是完整的，只是快照副本缺这一份。
        // 真投毒（内容被换）哈希对不上，仍走 snapshot-corrupt 降级，不会被这里放过。
        if (await this.#workspaceMatches(entry.path, entry.sha256)) {
          this.#onWarn(
            `快照 ${snapshotId} 的清单多列了 ${entry.path}（提交里没有，工作区副本完好）——已跳过该条，建议保存一次新快照补齐`,
          )
          continue
        }
        throw new RestoreError(
          'snapshot-file-missing',
          `快照提交里缺少文件：${entry.path}（${ref}；${show.stderr.trim().slice(0, 200)}）`,
          entry,
        )
      }
      const bytes = Buffer.isBuffer(show.stdout) ? show.stdout : Buffer.from(show.stdout, 'utf8')
      const digest = createHash('sha256').update(bytes).digest('hex')
      if (digest !== entry.sha256) {
        throw new RestoreError(
          'snapshot-corrupt',
          `快照文件校验失败：${entry.path}（期望 ${entry.sha256.slice(0, 12)}… 实际 ${digest.slice(0, 12)}…）`,
          { path: entry.path, expected: entry.sha256, actual: digest },
        )
      }
      checked++
    }

    // 工作区被截断成 0 字节仍然要救：重放读的是工作区文件，不是 git 对象。
    // 进程被强杀 / 磁盘写一半会把文件清空，git 里还有干净副本（评价 2 实测发现）。
    for (const entry of manifest.files) {
      if (!entry.path.startsWith('journal/')) continue
      const absolute = join(this.#root, entry.path)
      let local: Buffer | undefined
      try {
        local = await readFile(absolute)
      } catch {
        continue
      }
      if (local.length > 0) continue
      const healed = await this.#selfHealFile(entry.path)
      if (healed) {
        this.#onWarn(`自愈：${entry.path} 已被截断成 0 字节，已从 git HEAD 恢复`)
      }
    }

    return { snapshotId, files: checked, createdAt: manifest.createdAt }
  }

  async #latestSnapshotId(): Promise<string | undefined> {
    try {
      const entries = await readdir(join(this.#root, 'snapshots'), { withFileTypes: true })
      const ids = entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort()
      return ids.at(-1)
    } catch {
      return undefined
    }
  }

  /**
   * 最新快照的捕获时刻。运行期 sync 用它做回灌守卫——只读 manifest，不算逐文件
   * sha256（那是校验路径的事，每个 sync 周期跑一遍太贵）。
   */
  async #latestSnapshotCreatedAt(): Promise<number | undefined> {
    try {
      const snapshotId = await this.#latestSnapshotId()
      if (!snapshotId) return undefined
      const manifest = await readManifest(this.#root, snapshotId)
      return manifest.createdAt
    } catch (error) {
      // 读不到就让调用方退回本机时钟：宁可这次守卫偏松，也不要因为读 manifest
      // 失败把整个 sync 打成异常。
      this.#onWarn(`读取快照捕获时刻失败（回灌按本机时钟判断，可能偏松）：${describe(error)}`)
      return undefined
    }
  }

  /**
   * 销毁墓碑查询（v0.6.7）：这个 agent 最后一次被 purge 的墙钟时刻。
   *
   * 只读一张小表，四条回灌各问一次，代价可以忽略。读不到就当没有墓碑——
   * 宁可少拦一条旧绑定，也不要因为查表失败把整次恢复打成异常。
   */
  #purgeAt(workspaceId: string, agentId: string): number | undefined {
    try {
      const row = this.#db.one<{ at: number }>(
        `SELECT at FROM agent_tombstone WHERE workspace_id = ? AND agent_id = ?`,
        [workspaceId, agentId],
      )
      if (!row) return undefined
      const at = Number(row.at)
      return Number.isFinite(at) ? at : undefined
    } catch {
      return undefined
    }
  }

  /** schema 版本闸门：新库自动建表，旧库自动迁移，更高的版本一律拒绝（会丢数据）。 */
  #verifySchema(): void {
    const current = readSchemaVersion(this.#db)
    if (current === SCHEMA_VERSION) return
    if (current > SCHEMA_VERSION) {
      throw new RestoreError(
        'schema-newer',
        `数据库 schema ${current} 比本插件支持的 ${SCHEMA_VERSION} 更新，请先升级插件`,
      )
    }
    const { from, to } = migrate(this.#db, SCHEMA_VERSION)
    this.#onWarn(`schema 迁移：${from} → ${to}`)
  }

  /** 回放后必须过的最后一道闸：库文件结构性损坏直接降级，不要带着坏页继续跑。 */
  async #integrityCheck(): Promise<void> {
    let rows: Array<Record<string, unknown>>
    try {
      rows = this.#db.all<Record<string, unknown>>('PRAGMA integrity_check')
    } catch (error) {
      // JsonDriver 等后端没有 PRAGMA：跳过而不是判死。
      this.#onWarn(`integrity_check 不可用，已跳过：${describe(error)}`)
      return
    }
    const verdict = rows[0] ? Object.values(rows[0])[0] : 'ok'
    if (String(verdict).toLowerCase() !== 'ok') {
      throw new RestoreError('integrity-check-failed', `integrity_check 失败：${String(verdict)}`, rows)
    }
  }

}

function describe(error: unknown): string {
  if (error instanceof Error) return `${error.name}: ${error.message}`
  return String(error)
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function num(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/** 供上层（UI/测试）复用：把毫秒时间转成快照 id。 */
export { snapshotIdOf }
