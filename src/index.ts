/**
 * dsh-shared-memories — 宿主入口（薄组合根）
 * ---------------------------------------------------------------------------
 * 具体实现拆在 host/app/** 下：
 *   - runtime.ts              Runtime 类型与一次装配的可变状态
 *   - host-bridge.ts          宿主最小接口与适配（lookupService / 会话读取 / 工作区摘除）
 *   - settings.ts             设置页读写（基线 / 覆盖层）
 *   - snapshot-coordinator.ts 快照触发、夜间整理节流与定时器
 *   - prompt-builder.ts       buildPrompt / refreshPrompt / 逐轮召回
 *   - auto-distill.ts         自动 / 手动提炼调度
 *   - api-deps.ts             控制台 HTTP 接口依赖装配
 *   - boot.ts                 异步启动恢复编排
 *   - events.ts               宿主事件 / Prompt 段 / 工具 / 信号注册与清理
 *
 * 装配顺序（顺序很重要，改之前先想清楚谁依赖谁）：
 *
 *   ① 立刻建 RestoreBarrier（此时状态 = cold，写入一律被拒）
 *   ② 异步 boot()：开库 → 迁移 → Journal → TemporalTree/ScopedQuery →
 *      RestoreEngine.restoreOnBoot() → ready（或 degraded）
 *   ③ 注册事件（**全部放进 ctx.effect**，插件卸载时随作用域一起销毁）：
 *        agent/created   → await barrier.wait()（PRD 1 的强一致性闸门）
 *        session/flush   → journal.flush() + 空闲防抖快照
 *        agent/disposed  → 关机式快照（多 agent 场景下做去抖合并）
 *        SIGINT/SIGTERM  → 同上，退出前落一次快照
 *   ④ 注册 System Prompt 段：人格 + 已确认 rule/pattern（PRD 7/9）
 */

import { Config, type Config as SharedConfig } from './config.js'
import { PLUGIN_ID } from './shared/message-source.js'
import { RestoreBarrier } from './host/snapshot/barrier.js'
import { boot } from './host/app/boot.js'
import { registerHostEffects } from './host/app/events.js'
import { createRuntime } from './host/app/runtime.js'
import { createSettingsController } from './host/app/settings.js'
import { createSnapshotCoordinator } from './host/app/snapshot-coordinator.js'
import type { SharedHost } from './host/app/host-bridge.js'

export const name = PLUGIN_ID

/**
 * 硬依赖只有一条：`systemPrompt`。
 *
 * `webServer` 和 `tools` 都是**可选服务**：宿主没有它们，记忆功能（journal /
 * 快照 / 召回 / 人格）照常工作，只是控制台接口 / 模型工具不注册。所以它们不能
 * 写进插件级 inject——inject 里声明的服务缺失会让整个 fiber 停在 INACTIVE，
 * headless / acp / sdk / sdk-minimal 四个 profile 里没有 webServer，插件就整块
 * 不激活（P2-G）。改为在 apply 里用 `host.inject([...])` 局部注入：服务就绪后才
 * 注册对应的接口 / 工具，既不拖垮无 webServer 的 profile，也不赌 bundle 顺序。
 */
export const inject = ['systemPrompt']

export { Config }

// 兼容既有外部/测试引用：拆分前这两个是 index.ts 的公开导出。
export { buildPrompt } from './host/app/prompt-builder.js'
export { detachSessionFromWorkspaces } from './host/app/host-bridge.js'

export const apply = (ctx: unknown, config: SharedConfig): void => {
  // 单点收窄：整个文件只在 `apply` 入口与宿主类型打交道，其余全是 SharedHost。
  // 这样 `@deepseek-ai/cordis` 装没装、装哪个小版本，都不会让插件编译失败。
  const host = ctx as SharedHost

  const runtime = createRuntime(config)

  const warn = (message: string): void => host.logger?.warn?.(`[shared-memories] ${message}`)

  // 设置页基线/覆盖层：构造时立即套用一次 overrides（与原实现一样，在 barrier 之前）。
  // applyInterval 回调要等快照协调器建好后才可用——它只在运行期 updateSettings 时被调。
  let applySnapshotInterval: ((seconds: number) => void) | undefined
  const settings = createSettingsController(runtime, config, (seconds) => applySnapshotInterval?.(seconds))

  // ① 闸门先立起来：ready 之前所有写入路径都会被 RestoreBlockedError 挡住。
  const barrier = new RestoreBarrier({
    blockUntilReady: config.restore.blockUntilReady,
    timeoutMs: config.restore.timeoutMs,
    onTransition: (event) => {
      if (event.to === 'degraded') {
        warn(`恢复降级（${event.reason ?? 'unknown'}）：本机记忆进入只读模式`)
      } else if (event.to === 'ready') {
        host.logger?.info?.('[shared-memories] 恢复完成，记忆可读写')
      }
    },
  })

  // 快照触发、夜间整理节流、interval timer（状态封装在协调器闭包里）。
  const snapshot = createSnapshotCoordinator(host, runtime, config, barrier, warn)
  applySnapshotInterval = snapshot.applyInterval

  // ② 启动恢复 + ③ 全部事件监听，都挂在同一个 effect 里。
  host.effect(() => {
    void boot(host, runtime, config, barrier, warn, snapshot.startIntervalTimer)
    return registerHostEffects(host, { runtime, config, barrier, warn, settings, snapshot })
  })
}
