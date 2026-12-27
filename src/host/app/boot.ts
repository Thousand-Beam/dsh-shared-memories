/**
 * boot 编排：开库 → 迁移 → 身份回填 → Journal → TemporalTree → PoisonGuard → git →
 * SnapshotEngine → RestoreEngine → Importer → PitfallStore → Consolidator →
 * SkillRegistry → UserProfileStore → PersonaIdentityStore → SessionPolicyStore →
 * 孤儿归并 → DistillService → DistillCursor → restoreOnBoot →（ready 时）
 * realignClock → 噪声清理 → refreshPrompt → 定时器。
 * ---------------------------------------------------------------------------
 * 步骤顺序、错误捕获与 warn 文案与拆分前的 index.ts 完全一致。
 */

import { join } from 'node:path'
import type { Config as SharedConfig } from '../../config.js'
import { Journal } from '../../shared/journal.js'
import { DistillCursor } from '../distill/cursor.js'
import { DistillService } from '../distill/service.js'
import { Consolidator } from '../memory/consolidate.js'
import { Importer } from '../memory/importer.js'
import { mergeOrphanAgents } from '../memory/merge-agent.js'
import { PersonaIdentityStore, backfillPersonaIdentities } from '../memory/persona-identity.js'
import { PitfallStore } from '../memory/pitfall.js'
import { PoisonGuard } from '../memory/poison.js'
import { pruneNoiseMemories } from '../memory/prune-noise.js'
import { SessionPolicyStore } from '../memory/session-policy.js'
import { SkillRegistry } from '../memory/skill-registry.js'
import { TemporalTree } from '../memory/timetree.js'
import { UserProfileStore } from '../memory/user-profile.js'
import type { RestoreBarrier } from '../snapshot/barrier.js'
import { applyPendingDerivedReset, SnapshotEngine } from '../snapshot/engine.js'
import { ExecGitRunner } from '../snapshot/git.js'
import { RestoreEngine } from '../snapshot/restore.js'
import { migrate, SCHEMA_VERSION } from '../storage/schema.js'
import { openSqliteDriver } from '../storage/sqlite-driver.js'
import { makeComplete, type SharedHost } from './host-bridge.js'
import { collectAgents, collectIdentities, collectProfiles, refreshPrompt } from './prompt-builder.js'
import type { Runtime } from './runtime.js'

/**
 * 异步启动恢复。任何一步失败都只 warn 并结算闸门（barrier.fail），
 * 不把异常冒给宿主，避免拖垮整个插件加载。
 */
export async function boot(
  host: SharedHost,
  runtime: Runtime,
  config: SharedConfig,
  barrier: RestoreBarrier,
  warn: (message: string) => void,
  startIntervalTimer: () => void,
): Promise<void> {
  const root = runtime.root
  const workspaceId = runtime.workspaceId
  const deviceId = runtime.deviceId
  try {
    // 上一次回退留下延迟清理标记时，必须在打开 SQLite 之前删除旧的派生库，否则
    // 库仍带着回退点之后的记忆（Windows 运行中文件被锁，不能在 rollback 当场删）。
    if (await applyPendingDerivedReset(root)) {
      host.logger?.info?.('[shared-memories] 已按回退标记清理派生库，正在从 journal 重放到回退点')
    }
    const db = await openSqliteDriver(join(root, 'memory.db'))
    runtime.db = db
    migrate(db, SCHEMA_VERSION)
    // 老库没有绑定：升级后第一件事是把"人"和"会话"对上号，
    // 否则用户装完新版本再点新会话，看到的还是"人格丢了"（等于没修）。
    try {
      const adopted = backfillPersonaIdentities(db)
      if (adopted > 0) warn(`身份回填：${adopted} 条会话 → 人格绑定`)
    } catch (cause) {
      warn(`身份回填失败（不影响对话）：${cause instanceof Error ? cause.message : String(cause)}`)
    }

    const journal = new Journal({ root, deviceId, onWarn: warn })
    await journal.open()
    runtime.journal = journal
    runtime.tree = new TemporalTree(db, journal, {
      emotionConfidenceGate: config.memory.distill.emotionConfidenceGate,
    })
    runtime.guard = new PoisonGuard({
      db,
      journal,
      trustBySource: config.poison.trustBySource,
      onWarn: warn,
    })

    const git = new ExecGitRunner({ cwd: root, timeoutMs: config.repo.timeoutMs })
    runtime.snapshots = new SnapshotEngine({
      root,
      deviceId,
      git,
      schemaVersion: SCHEMA_VERSION,
      keep: config.snapshot.keep,
      pinProtected: config.snapshot.pinProtected,
      maxBytes: config.snapshot.maxBytes,
      authorName: config.repo.authorName,
      authorEmail: config.repo.authorEmail,
      onWarn: warn,
      // D-03：rollback 追加截断墓碑需要 journal 引用。
      journal,
      collectState: () => ({
        agents: collectAgents(runtime),
        userProfiles: collectProfiles(runtime),
        personaIdentities: collectIdentities(runtime),
      }),
    })

    runtime.restore = new RestoreEngine({
      root,
      db,
      journal,
      barrier,
      git,
      onWarn: warn,
      allowMissingSnapshot: true,
    })

    runtime.importer = new Importer({
      tree: runtime.tree,
      guard: runtime.guard,
      db,
      journal,
      onWarn: warn,
      // V62-10：kind=pitfall 的导入项同时落 pitfall 表。回调延迟引用 runtime.pitfalls——
      // PitfallStore 在本构造之后才赋值（见下方 :559），但回调只在 import() 运行时触发。
      recordPitfall: async (input) => {
        await runtime.pitfalls?.record({
          scope: input.scope,
          observation: input.observation,
          author: input.author,
        })
      },
    })

    // 踩坑链（observation → lesson → pattern → rule）。升格请求带 TTL 存在内存里，
    // 过期即作废——这是"改 System Prompt 必须当下确认"的实现约束。
    runtime.pitfalls = new PitfallStore({ db, journal, onWarn: warn })

    // V62-03：夜间整理器装配。之前 Consolidator 是死代码——config 里有 consolidate.*
    // 配置，但没有任何地方 new 它、也没有定时任务调 run()，所以「去重/合并/修剪」从未执行。
    // 阈值来自 config.memory.consolidate.mergeSimilarity 与 config.memory.forgetting.pruneBelow。
    runtime.consolidator = new Consolidator({
      db,
      journal,
      pruneBelow: config.memory.forgetting.pruneBelow,
      similarityGate: config.memory.consolidate.mergeSimilarity,
      stalePenalty: config.memory.forgetting.stalePenalty,
      onWarn: warn,
    })

    // 技能注册表带 journal：控制台上的挂载/卸载/开关都会写 `skill.*` 事件，
    // 这样"没来得及打快照就换机"也不会丢技能。
    runtime.skills = new SkillRegistry({ db, journal, clock: () => Date.now(), onWarn: warn })
    runtime.userProfile = new UserProfileStore({ db, journal, clock: () => Date.now(), onWarn: warn })
    runtime.identity = new PersonaIdentityStore({
      db,
      journal,
      clock: () => Date.now(),
      onWarn: warn,
      inheritOnNewSession: config.identity.inheritOnNewSession,
      inheritWindowMs: config.identity.inheritWindowMs,
    })

    // 会话策略与提炼服务：这里不碰网络，纯本地对象，失败也不该拖死 boot。
    runtime.policies = new SessionPolicyStore({ db, clock: () => Date.now(), onWarn: warn })

    // 孤儿作用域归并（`memory:merge-agent`）：身份回填只处理"空壳会话"，
    // 已经写过记忆的旧会话只能靠这一步搬回人格名下 —— 否则那批记忆永远是
    // persona 视图里的黑洞（写进去了，但谁也不认领）。
    // 幂等：跑完孤儿集合为空；journal 重放把它们变回来，下次启动再收敛。
    try {
      const merged = await mergeOrphanAgents({ db, identity: runtime.identity, clock: () => Date.now(), onWarn: warn })
      if (merged.merged > 0) {
        host.logger?.info?.(
          `[shared-memories] 孤儿记忆归并：${merged.merged} 个作用域，${merged.entities} 个实体（并掉 ${merged.collapsed} 个重复），${merged.rows} 行附随数据`,
        )
      }
    } catch (cause) {
      warn(`孤儿记忆归并失败（不影响对话）：${cause instanceof Error ? cause.message : String(cause)}`)
    }

    runtime.distill = new DistillService({
      db,
      tree: runtime.tree,
      identity: runtime.identity,
      policies: runtime.policies,
      workspaceId,
      deviceId,
      guard: runtime.guard,
      complete: makeComplete(host, warn),
      onWarn: warn,
    })

    // 自动提炼水位：边聊边记的"上次记到哪儿"。
    runtime.cursor = new DistillCursor({ db, clock: () => Date.now(), onWarn: warn })

    const outcome = await runtime.restore.restoreOnBoot()
    runtime.booted = true
    if (outcome.status === 'ready') {
      // pull 到远端 journal 后重新对齐 Lamport 时钟：open() 时对齐的是本地水位，
      // 远端记录可能带更高 lc，不对齐会让本设备新事件被 readMerged 排到远端之前。
      await journal.realignClock()
      // 噪声自愈：早期启发式把"助手写给用户看的操作步骤"当事实存进库，
      // 已经在库里的脏数据不会自己消失，而且 journal 是 append-only 的。
      // 这里每轮启动扫一遍活实体，命中就写 `memory.forget` 墓碑再标死；
      // 幂等：第二遍扫到的都是 forgotten，forgotten 计数为 0，不会刷日志。
      try {
        const pruned = await pruneNoiseMemories({ db, journal, workspaceId, clock: () => Date.now() })
        if (pruned.forgotten > 0) {
          host.logger?.info?.(
            `[shared-memories] 噪声记忆清理：${pruned.forgotten}/${pruned.scanned} 条（${JSON.stringify(pruned.reasons)}）`,
          )
        }
      } catch (cause) {
        warn(`噪声记忆清理失败（不影响对话）：${cause instanceof Error ? cause.message : String(cause)}`)
      }
      await refreshPrompt(runtime, config)
      if (config.snapshot.triggers.interval) startIntervalTimer()
    }
  } catch (error) {
    warn(`启动失败：${error instanceof Error ? error.message : String(error)}`)
    // boot 中途失败也必须结算闸门，否则 agent/created 会一直挂着。
    barrier.fail('boot-failed', error)
  }
}
