/**
 * dsh-shared-memories — 宿主会话日志回收
 * ---------------------------------------------------------------------------
 * 从 purge.ts 拆出的宿主侧清理：只删 `~/.dsh/sessions/<slug>/<sessionId>` 对应的
 * 会话日志（先 rename 到回收区 .purge-trash 再 rm）。投影缓存与 workspace 记账
 * 属于宿主持有状态，这里不碰。失败只记进 failures / warn，绝不上抛。
 */

import { randomUUID } from 'node:crypto'
import { mkdir, readdir, rename, rm } from 'node:fs/promises'
import { basename, join } from 'node:path'

import { codeOf, messageOf } from './atomic-file.js'

/* ── 宿主会话日志（侧栏那一行的真正来源）────────────────────────────────── */

const SESSION_NAME_PREFIX = 'session-'

/** `session-<uuid>` 与裸 `<uuid>` 是同一条会话的两种落盘命名。 */
function bareSessionId(name: string): string {
  return name.startsWith(SESSION_NAME_PREFIX) ? name.slice(SESSION_NAME_PREFIX.length) : name
}

interface DropSessionOptions {
  readonly sessionStoreRoot: string
  /** 回收区目录：放在 sessions/ 之外，宿主扫 header 不会把它当会话目录。 */
  readonly trashDir: string
  readonly agentId: string
  /** 原始会话 id（前端传的 sessionId）。继承型会话的目录名是这个，不是人格 id。 */
  readonly sessionId?: string
  readonly warn: (message: string) => void
  readonly failures: string[]
}

/**
 * 删掉 `<root>/<cwd-slug>/<sessionId>` 与 `<root>/<cwd-slug>/session-<sessionId>`。
 *
 * 只按"归一化后完全相等"匹配，绝不做前缀/模糊匹配 —— 这条路径上乱删一个目录
 * 就是用户的一整段对话没了。删除走"先 rename 到 .purge-trash 再 rm"：
 * rename 是原子的，行会立刻从下一次扫描里消失；rename 撞上占用才退化成直接删。
 *
 * `sessionId` 是前端传的会话目录名，`agentId` 是解出来的人格 id——继承型会话里
 * 两者不同（目录叫 `session-8cc2…`，人格叫 `lead`），按人格 id 匹配不到任何目录，
 * 会让「重启后行消失」落空。所以这里优先用 sessionId，缺省才回退 agentId。
 */
async function dropSessionLogs(options: DropSessionOptions): Promise<number> {
  const { sessionStoreRoot, trashDir, agentId, sessionId, warn, failures } = options
  const target = bareSessionId(sessionId ?? agentId)
  if (target === '') return 0

  let slugs: string[]
  try {
    const entries = await readdir(sessionStoreRoot, { withFileTypes: true })
    slugs = entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name)
  } catch (cause) {
    // 没装过会话持久化（目录不存在）是正常情况，不该算失败。
    if (codeOf(cause) !== 'ENOENT') failures.push(`读会话目录失败：${sessionStoreRoot}：${messageOf(cause)}`)
    return 0
  }

  let removed = 0
  for (const slug of slugs) {
    if (slug === TRASH_DIR) continue
    const dir = join(sessionStoreRoot, slug)
    let names: string[]
    try {
      const entries = await readdir(dir, { withFileTypes: true })
      names = entries.map((entry) => entry.name).filter((name) => bareSessionId(name) === target)
    } catch (cause) {
      failures.push(`读会话目录失败：${dir}：${messageOf(cause)}`)
      continue
    }
    for (const name of names) {
      const full = join(dir, name)
      try {
        const { residue } = await discardIn(trashDir, full)
        removed += 1
        if (residue) {
          failures.push(`回收区残留副本未清：${full}（已移出会话目录，但 trash 里留了一份完整日志）`)
        }
      } catch (cause) {
        failures.push(`删会话日志失败：${full}：${messageOf(cause)}`)
      }
    }
  }

  if (removed > 0) warn(`已删除 ${removed} 份宿主会话日志`)
  return removed
}

const TRASH_DIR = '.purge-trash'

interface HostTraceOptions {
  readonly hostRoot: string
  readonly agentId: string
  /** 原始会话 id（前端传的 sessionId），会话目录名按它匹配，不按人格 id。 */
  readonly sessionId?: string
  readonly warn: (message: string) => void
  readonly failures: string[]
}

/**
 * 宿主侧痕迹：只删会话日志（`~/.dsh/sessions/<slug>/<sessionId>`）。
 *
 * 不再删投影缓存和 workspace 记账（曾经删过，真机踩坑回退）：
 * - `storages/workspace.json` 由宿主 workspace registry 独占持久化，插件直接改磁盘
 *   会跟宿主内存态打架：侧栏把已归档会话当成「找不到 workspace」的 stray 行，
 *   掉进「未分组」，渲染成「未命名」幽灵（时间还是几天前）。
 * - `storages/session_projcache/sessions/<id>.json` 是侧栏标题投影，删了就没标题，
 *   同样变「未命名」。
 *
 * 让行真正消失是两段式：
 *   运行期 → 前端 archiveSession 归档（宿主原生机制，行从默认分组隐藏）；
 *   重启后 → 这里删掉的会话日志让宿主 header 索引扫不到，行彻底不再出现。
 * 归档在前、删日志在后（purge 处理器就是这顺序），archiveSession 的 sessionKnown
 * 校验时日志还在，不会被「会话不存在」拒绝。
 */
export async function dropHostSessionTraces(options: HostTraceOptions): Promise<number> {
  const trashDir = join(options.hostRoot, TRASH_DIR)
  // 上次运行的 residue 可能留在回收区里（rename 成功、rm 失败），重跑 purge 时
  // 目标已移出 sessions/、dropSessionLogs 扫描不到，这些完整副本会永久残留。
  // 所以每次入口先清扫回收区，把上次没删干净的东西删掉。
  await sweepTrash(trashDir, options.warn, options.failures)
  return dropSessionLogs({
    sessionStoreRoot: join(options.hostRoot, 'sessions'),
    // 回收区放在 sessions/ 之外：宿主扫 header 时不会把 .purge-trash 当会话目录。
    trashDir,
    agentId: options.agentId,
    sessionId: options.sessionId,
    warn: options.warn,
    failures: options.failures,
  })
}

/**
 * 清空回收区目录。上次 `discardIn` 的 residue（rename 成功、rm 失败）会留下
 * 完整会话日志副本，重跑 purge 时它已不在 sessions/ 下、扫描不到，必须在这里
 * 主动清掉，否则「彻底销毁」会永久留一份可恢复的副本。
 */
async function sweepTrash(trashDir: string, warn: (message: string) => void, failures: string[]): Promise<void> {
  let entries
  try {
    entries = await readdir(trashDir, { withFileTypes: true })
  } catch (cause) {
    // 回收区不存在是正常情况（从未产生 residue）。
    if (codeOf(cause) !== 'ENOENT') {
      warn(`清扫回收区失败：${messageOf(cause)}`)
      failures.push(`清扫回收区失败：${messageOf(cause)}`)
    }
    return
  }
  for (const entry of entries) {
    try {
      await rm(join(trashDir, entry.name), { recursive: true, force: true, maxRetries: 3 })
    } catch (cause) {
      // 残留删不掉 = 完整会话日志副本还躺在回收区里，「彻底销毁」不能报成功。
      // 与 dropSessionLogs 的 residue 同等待遇：进 failures，让 purge 抛 partial。
      warn(`清扫回收区残留失败：${entry.name}：${messageOf(cause)}`)
      failures.push(`回收区残留未清：${entry.name}：${messageOf(cause)}`)
    }
  }
}

/**
 * 把 target 挪进同一卷的回收区再删；挪不动就原地删。
 * 返回 `residue=true` 表示"文件已移出原位，但回收区里的副本没删干净"——
 * 这是删除不彻底，调用方必须记进 failures，否则「彻底销毁」会静默留完整副本。
 */
async function discardIn(trashDir: string, target: string): Promise<{ residue: boolean }> {
  try {
    await mkdir(trashDir, { recursive: true })
    const parked = join(trashDir, `${basename(target)}-${randomUUID()}`)
    await rename(target, parked)
    try {
      await rm(parked, { recursive: true, force: true, maxRetries: 3 })
      return { residue: false }
    } catch {
      // rename 成功 = 会话日志已从 sessions/ 移走；但回收区副本删不掉等于别处留了
      // 一份完整日志，必须上报，不能 `.catch(() => undefined)` 静默吞。
      return { residue: true }
    }
  } catch {
    // rename 失败（多半被占用）：退化成原地删。
  }
  await rm(target, { recursive: true, force: true, maxRetries: 3 })
  return { residue: false }
}
