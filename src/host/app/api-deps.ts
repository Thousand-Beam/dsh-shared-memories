/**
 * 控制台 HTTP 接口的依赖装配（MemoriesApiDeps）。
 * ---------------------------------------------------------------------------
 * 所有方法体逐字照搬拆分前的 index.ts：只把闭包变量改为显式传入或从 runtime 读取。
 * 各 accessor 都是"调用时再读 runtime"，所以 boot 尚未就绪时也能安全地返回 undefined。
 */

import { dirname } from 'node:path'
import type { Config as SharedConfig } from '../../config.js'
import { normalizeRuleCards } from '../../shared/persona-tone.js'
import { runDoctor } from '../doctor.js'
import type { ConnectionLike, MemoriesApiDeps } from '../http/routes.js'
import { purgeAgent, PurgeError, type PurgeResult } from '../memory/purge.js'
import type { RestoreBarrier } from '../snapshot/barrier.js'
import { SnapshotError } from '../snapshot/engine.js'
import type { SnapshotTrigger } from '../snapshot/manifest.js'
import { startDistill } from './auto-distill.js'
import {
  detachSessionFromWorkspaces,
  listSessionsFor,
  lookupService,
  readSessionTurns,
  type SharedHost,
  type WorkspaceRegistryLike,
} from './host-bridge.js'
import { buildPrompt, refreshPrompt } from './prompt-builder.js'
import type { Runtime } from './runtime.js'
import type { SettingsController } from './settings.js'

export interface ApiDepsInput {
  host: SharedHost
  runtime: Runtime
  config: SharedConfig
  barrier: RestoreBarrier
  warn: (message: string) => void
  snapshotNow: (trigger: SnapshotTrigger) => Promise<unknown>
  readSettings: SettingsController['readSettings']
  updateSettings: SettingsController['updateSettings']
}

export function createApiDeps(input: ApiDepsInput): MemoriesApiDeps {
  const { host, runtime, config, barrier, warn, snapshotNow, readSettings, updateSettings } = input
  const root = runtime.root
  const workspaceId = runtime.workspaceId
  const deviceId = runtime.deviceId

  return {
    config,
    barrier,
    workspaceId,
    deviceId,
    onWarn: warn,
    refreshPrompts: () => {
      try {
        void refreshPrompt(runtime, config).catch((error: unknown) => {
          warn(`提示词缓存重建失败：${error instanceof Error ? error.message : String(error)}`)
        })
      } catch (error) {
        warn(`提示词缓存重建失败：${error instanceof Error ? error.message : String(error)}`)
      }
    },
    db: () => runtime.db,
    snapshots: () => runtime.snapshots,
    restore: () => runtime.restore,
    connection: lookupService(host, 'connection') as ConnectionLike | undefined,
    saveNow: async () => {
      const result = (await snapshotNow('manual')) as
        | {
            manifest?: { snapshotId: string }
            commit?: string
          }
        | undefined
      const snapshotId = result?.manifest?.snapshotId
      if (!snapshotId) {
        throw new SnapshotError('snapshot-failed', '手动保存未生成快照（manual 触发开关已关闭、恢复未就绪或引擎失败）')
      }
      return { snapshotId, commit: result?.commit }
    },
    readSettings,
    updateSettings,
    doctor: async () =>
      runDoctor({
        root,
        keep: config.snapshot.keep,
        authorName: config.repo.authorName,
        authorEmail: config.repo.authorEmail,
        deviceId: runtime.deviceId,
        timeoutMs: config.repo.timeoutMs,
      }),
    pitfalls: () => runtime.pitfalls,
    skills: () => runtime.skills,
    skillsCatalog: () => runtime.skillsCatalog,
    userProfile: () => runtime.userProfile,
    identity: () => runtime.identity,
    policies: () => runtime.policies,
    sessions: () => listSessionsFor(host),
    sessionTurns: async (sessionId) => readSessionTurns(host, sessionId, warn),
    distill: (input) => startDistill(host, runtime, input.sessionId, input.mode, warn),
    distillJob: (input) => (input.jobId !== undefined ? runtime.jobs.get(input.jobId) : runtime.jobs.latestFor(input.sessionId ?? '')),
    purge: async (input) => {
      const db = runtime.db
      if (db === undefined) throw new Error('记忆库尚未就绪')
      try {
        // hostRoot：顺手清掉宿主侧会话日志（sessions/<slug>/<sessionId>），
        // 否则侧栏会留下一个点不开的空壳（记忆没了、那一行还在）。
        const run = () =>
          purgeAgent({
            db,
            root,
            workspaceId,
            agentId: input.agentId,
            sessionId: input.sessionId,
            hostRoot: dirname(root),
            onWarn: warn,
          })
        // 写闸门：purge 会原子重写 journal 文件，快照 capture 也在读这些文件算 sha256，
        // 两者并发会算出与磁盘脱节的 manifest sha。所以 purge 也走 withGate 与快照互斥。
        const journal = runtime.journal
        if (journal) await journal.flush()
        // 内存登记清理：purge 删了 persona_state（墓碑九条 DELETE），但 runtime.liveAgents
        // 这个内存 Map 没动。不删掉的话，下一次快照 collectAgents 会把它并回来，生成
        // persona/<id>.json 空壳 + agents.json 幽灵登记（评价三 P1）。这里把被销毁的
        // 人格 id 与原始会话 id 都从内存登记里摘掉。
        const dropPresence = (): void => {
          runtime.liveAgents.delete(input.agentId)
          if (input.sessionId && input.sessionId !== input.agentId) runtime.liveAgents.delete(input.sessionId)
        }
        let result: PurgeResult
        if (journal === undefined) {
          result = await run()
          dropPresence()
        } else {
          result = await journal.withGate(async () => {
            // 墓碑的 lc 是 maxLc+1，但 Journal.#lc 内存计数没动（墓碑绕过 Journal 直接
            // 落盘）。不重对齐的话，进程内下一条 append 的 lc 会 <= maxLc < 墓碑 lc，
            // 排在墓碑前，重放时被墓碑的 DELETE 一并抹掉——销毁把销毁之后的数据删了。
            // 这里把内存时钟对齐到墓碑水位之上，让后续写入排在墓碑之后、不被误删。
            const r = await run()
            await journal.realignClock()
            dropPresence()
            return r
          })
        }
        // 宿主工作区记账摘除：archiveSession 只把会话藏进归档组、保留 sessionIds
        // 槽位（dsh-workspace 注释：archived session keeps its sessionIds slot），
        // 宿主重启 bootstrap 重扫时会把这行重新列出来——这就是「销毁后侧栏又出现」。
        // detachSession 走宿主自己的 table.update 写路径（不直接改 workspace.json），
        // 幂等且不会跟宿主内存态打架（v0.3.4「未分组幽灵」的教训：不碰磁盘记账）。
        await detachSessionFromWorkspaces(
          runtime.workspaceRegistry ?? (lookupService(host, 'workspaceRegistry') as WorkspaceRegistryLike | undefined),
          input.sessionId ?? input.agentId,
          warn,
        )
        return result
      } catch (cause) {
        // 关键：这里绝不能让裸异常冒到宿主。
        // 文件被占用（EBUSY）、库只读这类事故会被 purgeAgent 收进 PurgeError；
        // 万一还有漏网的，也在这里统一包成业务错误，交给 HTTP 层翻成 JSON。
        if (cause instanceof PurgeError) throw cause
        warn(`彻底销毁异常：${cause instanceof Error ? cause.message : String(cause)}`)
        throw new PurgeError('purge-failed', cause instanceof Error ? cause.message : String(cause))
      }
    },
    importMemories: async (input) => {
      if (!runtime.importer) throw new Error('记忆库尚未就绪')
      const report = await runtime.importer.import({
        scope: { workspaceId, agentId: runtime.identity?.resolve(input.agentId || 'default') ?? (input.agentId || 'default'), deviceId },
        content: input.content,
        format: input.format,
      })
      return { parsed: report.parsed, written: report.written, quarantined: report.quarantined }
    },
    // 洗白 = 重新开一个版本。走 TemporalTree 而不是自己拼 INSERT，
    // 否则"关闭旧版本 / seq 递增 / 写 journal"这三件事必然漏一件。
    reopenQuarantine: async (input) => {
      if (!runtime.tree) throw new Error('记忆库尚未就绪')
      const opened = await runtime.tree.openVersion({
        scope: { workspaceId, agentId: runtime.identity?.resolve(input.agentId || 'default') ?? (input.agentId || 'default'), deviceId },
        kind: input.kind as Parameters<typeof runtime.tree.openVersion>[0]['kind'],
        subjectKey: input.subjectKey,
        text: input.text,
        emotion: input.emotion ?? undefined,
        // 人工核实过的内容给高信任度：它已经过了一次人眼审查。
        trust: 0.8,
        author: 'user',
      })
      if (opened.deduped) warn(`洗白内容与现有记忆一致，未新增版本：${opened.entity.entity_id}`)
    },
    // 隔离区裁决（批准/销毁）：改状态 + 写 journal，归属校验在 PoisonGuard 内做。
    // 注意 agentId 不做 identity.resolve——它来自 quarantine 表里写入时记录的 agent_id，
    // resolve 会改写成当前 persona id，反而让 guard 的 WHERE agent_id 匹配不到原记录。
    approveQuarantine: async (input) => {
      if (!runtime.guard) throw new Error('记忆库尚未就绪')
      await runtime.guard.approve(input.quarantineId, input.by, {
        workspaceId,
        agentId: input.agentId,
        deviceId,
      })
    },
    destroyQuarantine: async (input) => {
      if (!runtime.guard) throw new Error('记忆库尚未就绪')
      await runtime.guard.destroy(input.quarantineId, input.by, {
        workspaceId,
        agentId: input.agentId,
        deviceId,
      })
    },
    // 忘记一条记忆：关活跃版本 + status='forgotten'。closeAt 会写 version.close
    // journal，所以这条删除能跨设备漫游（不会在冷启动时被 journal 回放复活）。
    forgetMemory: async (input) => {
      const db = runtime.db
      if (!db || !runtime.tree) throw new Error('记忆库尚未就绪')
      const agentId = runtime.identity?.resolve(input.agentId || 'default') ?? (input.agentId || 'default')
      const scope = { workspaceId, agentId, deviceId }
      // 区分「从未存在」与「已 forgotten」：前者是调用方 id 拼错（404），
      // 后者是幂等重复删（200 false），两者不能混成同一个 {forgotten:false}。
      const entity = db.one<{ entity_id: string; status: string }>(
        `SELECT entity_id, status FROM memory_entity WHERE entity_id = ? AND workspace_id = ? AND agent_id = ?`,
        [input.entityId, workspaceId, agentId],
      )
      if (!entity) return { forgotten: false, exists: false }
      if (entity.status !== 'forgotten') {
        const active = db.one<{ valid_from: number }>(
          `SELECT valid_from FROM memory_version WHERE entity_id = ? AND valid_until IS NULL`,
          [input.entityId],
        )
        if (active) {
          const at = Math.max(Date.now(), active.valid_from + 1)
          await runtime.tree.closeAt(input.entityId, at, scope, 'user')
        }
        db.run(
          `UPDATE memory_entity SET status = 'forgotten', updated_at = ?
             WHERE entity_id = ? AND workspace_id = ? AND agent_id = ?`,
          [Date.now(), input.entityId, workspaceId, agentId],
        )
        return { forgotten: true, exists: true }
      }
      return { forgotten: false, exists: true }
    },
    // 修改一条记忆的正文：开新版本（旧版本自动进时间树），不直接覆盖原文。
    editMemory: async (input) => {
      const db = runtime.db
      if (!db || !runtime.tree) throw new Error('记忆库尚未就绪')
      const agentId = runtime.identity?.resolve(input.agentId || 'default') ?? (input.agentId || 'default')
      const entity = db.one<{ entity_id: string; kind: string; subject_key: string; trust: number }>(
        `SELECT entity_id, kind, subject_key, trust FROM memory_entity WHERE entity_id = ? AND workspace_id = ? AND agent_id = ?`,
        [input.entityId, workspaceId, agentId],
      )
      if (!entity) return { versionId: '' }
      const opened = await runtime.tree.openVersion({
        scope: { workspaceId, agentId, deviceId },
        kind: entity.kind as Parameters<typeof runtime.tree.openVersion>[0]['kind'],
        subjectKey: entity.subject_key,
        text: input.text,
        entityId: entity.entity_id,
        trust: entity.trust,
        author: 'user',
      })
      return { versionId: opened.version.version_id }
    },
    // 删除一条踩坑记录（物理删除 + 审计，不写 journal，见 PitfallStore.remove 注释）。
    deletePitfall: async (input) => {
      const pitfalls = runtime.pitfalls
      if (!pitfalls) throw new Error('踩坑库尚未就绪')
      const agentId = runtime.identity?.resolve(input.agentId || 'default') ?? (input.agentId || 'default')
      return pitfalls.remove(input.pitfallId, { workspaceId, agentId, deviceId })
    },
    // 情感纠错：改版本的情感标注，写 version.emotion journal 可跨设备漫游（P1-E）。
    fixEmotion: async (input) => {
      const db = runtime.db
      if (!db || !runtime.tree) throw new Error('记忆库尚未就绪')
      const agentId = runtime.identity?.resolve(input.agentId || 'default') ?? (input.agentId || 'default')
      const scope = { workspaceId, agentId, deviceId }
      return runtime.tree.fixEmotion({
        versionId: input.versionId,
        label: input.label,
        subject: input.subject,
        trigger: input.trigger,
        intensity: input.intensity,
        scope,
        author: 'user',
      })
    },
    // 设置人格内容：先写 journal（真相），再写 persona_state（物化视图）。
    // v0.4 之前 writePersona 直接写库不写 journal，人格靠 persona/*.json 快照回灌，
    // 两台设备并发改人格会 Last-Write-Wins（评价三实测）。现在走 persona.update 事件，
    // 跨设备按 lc 因果排序收敛，两边的编辑按序合并而不是互相覆盖。
    setPersona: async (input) => {
      const db = runtime.db
      const journal = runtime.journal
      if (!db || !journal) throw new Error('记忆库尚未就绪')
      const agentId = runtime.identity?.resolve(input.agentId || 'default') ?? (input.agentId || 'default')
      const now = Date.now()
      const ruleCards = normalizeRuleCards(input.ruleCards)
      // 先落 journal（跨设备真相），再写物化视图；即使物化写失败，下次重放也能重建。
      await journal.append({
        op: 'persona.update',
        workspaceId,
        agentId,
        name: input.name,
        age: input.age,
        traits: JSON.stringify(input.traits),
        baselineHash: input.baselineHash,
        ruleCards: JSON.stringify(ruleCards),
      })
      db.run(
        `INSERT INTO persona_state (agent_id, workspace_id, name, age, traits, baseline_hash, updated_at, rule_cards)
           VALUES (?,?,?,?,?,?,?,?)
           ON CONFLICT(agent_id, workspace_id) DO UPDATE SET
             name = excluded.name, age = excluded.age, traits = excluded.traits,
             baseline_hash = excluded.baseline_hash, updated_at = excluded.updated_at,
             rule_cards = excluded.rule_cards`,
        [agentId, workspaceId, input.name, input.age, JSON.stringify(input.traits), input.baselineHash, now, JSON.stringify(ruleCards)],
      )
      db.run(
        `INSERT INTO audit_log (audit_id, workspace_id, agent_id, action, detail, created_at)
           VALUES (?,?,?,?,?,?)`,
        [`aud_${now.toString(36)}_${Math.random().toString(36).slice(2, 10)}`, workspaceId, agentId, 'persona.edit', JSON.stringify({ ...input, ruleCards }), now],
      )
      // 立刻重建这个 agent 的提示词缓存：下一次对话就要用上新的人格/卡片，不等重启。
      // 渲染失败不该回滚已保存的数据——缓存里的旧值会被下一次 refreshPrompt 覆盖。
      try {
        runtime.promptCache.set(agentId, buildPrompt(runtime, config, agentId))
      } catch {
        /* 让保存优先 */
      }
      return {
        agentId,
        workspaceId,
        name: input.name,
        age: input.age,
        traits: input.traits,
        baselineHash: input.baselineHash,
        ruleCards,
        updatedAt: now,
      }
    },
  }
}
