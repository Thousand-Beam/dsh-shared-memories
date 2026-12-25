/**
 * dsh-shared-memories — journal → SQLite 回放器
 * ---------------------------------------------------------------------------
 * 从 restore.ts 拆出的独立模块：ReplayApplier 只负责按事件因果顺序把 journal
 * 记录幂等重放进 SQLite。恢复引擎的校验/回灌编排仍留在 restore.ts；
 * 本模块不反向依赖恢复入口。
 */

import type { SqlDriver } from '../../shared/types.js'
import type { JournalRecord } from '../../shared/journal.js'
import { STAGE_ORDER, type PitfallStage } from '../memory/pitfall.js'
import { normalizeRuleCards } from '../../shared/persona-tone.js'

export interface ReplayStats {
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

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function num(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}
