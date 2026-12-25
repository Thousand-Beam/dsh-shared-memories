/**
 * dsh-shared-memories — 彻底销毁（Hard Delete）编排器
 * ---------------------------------------------------------------------------
 * 把一个人从"数据库 + 事件日志"里同时抹掉。执行顺序固定：
 *
 *   ① 删库（先取实体 id → 计数 → 事务内逐条兜底删除）
 *   ② 改写 journal：物理剔除 + 墓碑
 *   ③ 派生状态文件（persona/*.json、state/*.json）
 *   ④ 宿主侧会话日志（只在给了 hostRoot 时）
 *   ⑤ 墓碑未能随 journal 落盘时再补写一次
 *
 * 契约沿用 purge.ts 头部说明：不向外抛非业务异常；文件 I/O 与 SQL 全部逐条兜住，
 * 失败只记进 `failures` + `onWarn`；只有"确实没删干净"时抛
 * `PurgeError('purge-partial')`，宿主进程永远活着。
 */

import type { SqlDriver } from '../../../shared/types.js'

import { messageOf } from './atomic-file.js'
import { scrubDerivedState } from './derived-state.js'
import { dropHostSessionTraces } from './host-logs.js'
import { appendTombstone, purgeJournal } from './journal-cleanup.js'
import { PurgeError, type PurgeOptions, type PurgeResult } from './types.js'

function countRows(db: SqlDriver, sql: string, params: readonly unknown[]): number {
  try {
    return db.all<Record<string, unknown>>(sql, params).length
  } catch {
    return 0
  }
}

/** 生成 `?, ?, ...` 占位符串（长度 = 数组长度）。 */
function placeholders(values: readonly unknown[]): string {
  return Array.from({ length: values.length }, () => '?').join(', ')
}

/** 物理销毁：库 + journal 一起清。返回真实删除的行数（不是"影响行数"的估算）。 */
export async function purgeAgent(options: PurgeOptions): Promise<PurgeResult> {
  const { db, root, workspaceId, agentId, sessionId } = options
  const warn = options.onWarn ?? (() => undefined)
  const at = (options.clock ?? (() => Date.now()))()
  const failures: string[] = []

  // 待清理的 id 集合：persona_state 行与 persona/<id>.json 的 key 既可能是人格 id
  // 也可能是会话 id（历史数据、继承路径、手动改绑），两者都要清，否则"销毁了但人格
  // 文件还在"会被下一次快照漫游到别的机器复活（P0-C）。
  const idKeys = [...new Set([agentId, sessionId].filter((v): v is string => typeof v === 'string' && v !== ''))]

  const fail = (label: string, cause: unknown): void => {
    const text = `${label}：${messageOf(cause)}`
    failures.push(text)
    warn(text)
  }

  // ── ① 删库：先取实体 id（版本表没有 workspace/agent 列，只能按 entity 删） ──
  // 读阶段也兜住：库没开、表缺列，都不该把宿主带走。
  let entities: { entity_id: string }[] = []
  try {
    entities = db.all<{ entity_id: string }>(
      'SELECT entity_id FROM memory_entity WHERE workspace_id = ? AND agent_id = ?',
      [workspaceId, agentId],
    )
  } catch (cause) {
    fail('读实体列表失败', cause)
  }

  const versions = countRows(
    db,
    'SELECT version_id FROM memory_version WHERE entity_id IN (SELECT entity_id FROM memory_entity WHERE workspace_id = ? AND agent_id = ?)',
    [workspaceId, agentId],
  )
  const quarantine = countRows(db, 'SELECT quarantine_id FROM quarantine WHERE workspace_id = ? AND agent_id = ?', [workspaceId, agentId])
  const personas = countRows(db, `SELECT agent_id FROM persona_state WHERE workspace_id = ? AND agent_id IN (${placeholders(idKeys)})`, [workspaceId, ...idKeys])
  const identities = countRows(db, `SELECT agent_id FROM persona_identity WHERE workspace_id = ? AND agent_id IN (${placeholders(idKeys)})`, [workspaceId, ...idKeys])
  const skills = countRows(db, 'SELECT skill_id FROM agent_skill WHERE workspace_id = ? AND agent_id = ?', [workspaceId, agentId])
  const policies = countRows(db, 'SELECT session_id FROM session_policy WHERE workspace_id = ? AND agent_id = ?', [workspaceId, agentId])
  const audits = countRows(db, 'SELECT audit_id FROM audit_log WHERE workspace_id = ? AND agent_id = ?', [workspaceId, agentId])

  const entityIds = new Set(entities.map((row) => row.entity_id))

  // 事务里逐条兜住：一条语句失败（表不存在、库只读）不能让整批回滚掉，
  // 更不能把异常交给宿主；残留在墓碑 replay 时会被再清一遍。
  const tx = (): void => {
    const step = (label: string, sql: string, params: readonly unknown[]): void => {
      try {
        db.run(sql, params)
      } catch (cause) {
        fail(label, cause)
      }
    }
    for (const entity of entities) {
      step('删版本', 'DELETE FROM memory_version WHERE entity_id = ?', [entity.entity_id])
    }
    step('删实体', 'DELETE FROM memory_entity WHERE workspace_id = ? AND agent_id = ?', [workspaceId, agentId])
    step('删踩坑', 'DELETE FROM pitfall WHERE workspace_id = ? AND agent_id = ?', [workspaceId, agentId])
    step('删隔离区', 'DELETE FROM quarantine WHERE workspace_id = ? AND agent_id = ?', [workspaceId, agentId])
    step('删人格状态', `DELETE FROM persona_state WHERE workspace_id = ? AND agent_id IN (${placeholders(idKeys)})`, [workspaceId, ...idKeys])
    step('删身份绑定', `DELETE FROM persona_identity WHERE workspace_id = ? AND agent_id IN (${placeholders(idKeys)})`, [workspaceId, ...idKeys])
    // 别的会话可能绑到这个人格上：一并解绑，否则"销毁了还继承"。
    step('断人格引用', `DELETE FROM persona_identity WHERE workspace_id = ? AND persona_id IN (${placeholders(idKeys)})`, [workspaceId, ...idKeys])
    step('删技能', 'DELETE FROM agent_skill WHERE workspace_id = ? AND agent_id = ?', [workspaceId, agentId])
    // 提炼水位也一起烧掉：留着会让"销毁后重开同名会话"以为已经记过了。
    step(
      '删提炼水位',
      'DELETE FROM distill_cursor WHERE session_id IN (SELECT session_id FROM session_policy WHERE workspace_id = ? AND agent_id = ?)',
      [workspaceId, agentId],
    )
    step('删会话策略', 'DELETE FROM session_policy WHERE workspace_id = ? AND agent_id = ?', [workspaceId, agentId])
    step('删审计', 'DELETE FROM audit_log WHERE workspace_id = ? AND agent_id = ?', [workspaceId, agentId])
  }
  try {
    db.transaction(tx)
  } catch (cause) {
    // 事务整体开不起来（例如 SQLITE_BUSY）——此时连逐条兜底都没跑，必须记一笔。
    fail('删库事务失败', cause)
  }

  // ── ② 改写 journal：物理剔除 + 墓碑 ──
  let journals = 0
  let records = 0
  let tombstone = false
  try {
    const purged = await purgeJournal({
      root,
      workspaceId,
      agentId,
      entityIds,
      at,
      warn,
      failures,
    })
    journals = purged.files
    records = purged.records
    tombstone = purged.tombstone
  } catch (cause) {
    // purgeJournal 自己已经全程兜底；能走到这里说明出了预期外的事，
    // 记下来继续写墓碑，绝不上抛。
    fail('改写 journal 失败', cause)
  }

  // ── ③ 派生状态文件（persona/*.json、state/*.json）──
  // 这些文件不进库、但会被快照带走；留着它们等于给"复活"留了条备胎。
  try {
    await scrubDerivedState({ root, workspaceId, agentId, sessionId, warn, failures })
  } catch (cause) {
    fail('清理派生状态失败', cause)
  }

  // ── ④ 宿主侧残留：会话日志（~/.dsh/sessions/<slug>/<sessionId>）──
  // 侧栏那一行不来自记忆库，而是宿主持久化的会话日志 + workspace 记账拼出来的。
  // 这里只删会话日志：运行期靠前端 archiveSession 归档隐藏，重启后宿主 header 索引
  // 扫不到它，行彻底消失。不碰投影缓存和 workspace.json（那是宿主持有状态，插件直接
  // 改磁盘会跟宿主内存态打架，正是 v0.3.4 修的幽灵 bug）。
  let sessionFiles = 0
  if (options.hostRoot !== undefined && options.hostRoot !== '') {
    try {
      sessionFiles = await dropHostSessionTraces({
        hostRoot: options.hostRoot,
        agentId,
        sessionId: options.sessionId,
        warn,
        failures,
      })
    } catch (cause) {
      fail('清理宿主会话痕迹失败', cause)
    }
  }

  if (!tombstone) {
    // 墓碑没写成功是最严重的一种"删了但会回来"，单独再试一次（用现场时间）。
    try {
      tombstone = await appendTombstone({ root, workspaceId, agentId, at: Math.max(at, Date.now()) })
    } catch (cause) {
      fail('补写墓碑失败', cause)
    }
  }

  const result: PurgeResult = {
    agentId,
    entities: entities.length,
    versions,
    quarantine,
    personas,
    identities,
    skills,
    policies,
    audits,
    journals,
    records,
    sessionFiles,
    tombstone,
    failures,
  }

  if (failures.length > 0) {
    // 业务错误：HTTP 层会把它翻成 4xx/5xx 的 JSON，前端弹 Toast。
    throw new PurgeError(
      'purge-partial',
      `销毁未完全成功（${failures.length} 项）：${failures.slice(0, 3).join('；')}`,
      result,
    )
  }

  return result
}
