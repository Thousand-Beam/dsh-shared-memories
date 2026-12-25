/**
 * 彻底销毁（Hard Delete）：把一个人从"数据库 + 事件日志"里同时抹掉。
 *
 * 为什么不能只删库表：
 *   journal 是真相源。下次冷启动 replay 会把删掉的记忆**原样重建**回来，
 *   于是"我删了它"变成"我删了，它还在"。所以销毁必须两件事一起做：
 *
 *   ① 删库：memory_entity / version / emotion / quarantine / persona_state /
 *      persona_identity / agent_skill / session_policy / audit_log 里该 Agent 的行；
 *   ② 改写 journal：把每个 `journal/devices/<device>/*.jsonl` 里属于该 Agent 的
 *      记录**物理剔除**（不是追加删除标记），再追加一条 `agent.purge` 墓碑，
 *      保证"更早的、还留在别的设备上的快照"在 replay 时也会被清掉。
 *
 * ── 2026-11-18 加固（宿主闪退事故）─────────────────────────────────────────
 * 事故：Windows 上 `rename()` 撞到被占用的 jsonl（EBUSY/EPERM）时异常一路
 * 冒到宿主，进程直接退出，墓碑没写进去，下次开机记忆"借尸还魂"。
 * 现在这个模块的契约是：
 *   1. **不向外抛任何非业务异常**。文件 I/O 与 SQL 全部逐条兜住，
 *      失败只记进 `failures` + `onWarn`；
 *   2. 只有在"确实没删干净"时抛 `PurgeError('purge-partial')`，
 *      由 HTTP 层翻译成 4xx/5xx 给前端弹 Toast —— 宿主进程永远活着；
 *   3. 改写文件一律 **先写临时文件 → fsync → rename**，rename 失败按
 *      EBUSY/EPERM 退避重试，仍失败才退回原地覆盖，绝不先删原文件；
 *   4. 墓碑最后写、且独立兜底：即使前面全挂，也要留下"此人已销毁"的证据，
 *      让下一次 replay 有机会把残留清掉。
 *
 * 这台机器上没有幽灵副本：文件被原地重写，删完 `git grep` 也搜不到原文。
 *
 * ── 模块拆分说明 ───────────────────────────────────────────────────────────
 * 本文件是公共入口（barrel），保持拆分前的全部导出名与签名；实现按职责拆到
 * ./purge/ 下的内聚模块，所有模块单向依赖、不反向 import 本文件：
 *   - types.ts           PurgeResult / PurgeOptions / PurgeError
 *   - orchestrator.ts    purgeAgent：删库 → journal → 派生状态 → 宿主日志 → 补写墓碑
 *   - journal-cleanup.ts journal 物理剔除、Lamport/seq 扫描与墓碑追加
 *   - derived-state.ts   persona/<id>.json 与 state/*.json 引用清理
 *   - host-logs.ts       宿主会话日志回收（.purge-trash 两段式删除）
 *   - atomic-file.ts     原子改写（临时文件 → fsync → rename）与占用退避重试
 */

export { PurgeError, type PurgeOptions, type PurgeResult } from './purge/types.js'
export { purgeAgent } from './purge/orchestrator.js'
