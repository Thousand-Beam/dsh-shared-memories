# 更新日志

## 0.6.11 — 2026-12-12

### 新增

- **跨设备活动日志**：每次快照、推送、拉取、恢复都会往 `log/devices/<设备>/<年-月>.ndjson` 追加一行，
  并跟着记忆仓库一起同步。任何一台机器 `pull` 之后都能看到「哪台、什么时候、做了什么」，
  不必去翻 git 历史猜。
- **`memory_activity` 工具**：模型可以直接查最近的活动记录（`limit` 1–100，可选 `device` 只看某一台）。

### 变更

- 活动日志目录不参与快照完整性校验：它在提交之后还会继续追加，收进清单必然让另一端恢复时
  误报 `snapshot-corrupt`。日志本身照常提交、照常同步。

## 0.6.10 — 2026-12-12

### 修复

- **0.3 的新会话入口绕过无痕**：`/side` 侧栏对话、IM 新建、会话续跑、导入的历史对话都不经过新建对话框，库里没有策略行，一律按「正常 + 增量」处理——默认无痕的用户在这些入口里说的话会被写进长期记忆，闸门连问的机会都没有。现在 `agent/created` 会给没有策略行的会话按配置补登记（`identity.defaultEphemeralForNewSessions`，默认关；关时一行都不写，行为与之前完全一致）。
- **面板样式不随插件卸载回收**：`installConsoleStyles()` 改为返回卸载函数，由 `ctx.effect` 交给框架管生命周期，插件停用后 `<head>` 里不留孤儿 `<style>`；没有 `effect` 的老宿主退回原行为。

### 变更

- 市场条目改用固定文件名 `dsh-shared-memories.tgz` + `releases/latest/download/`：以后发版只覆盖同名资产，条目和安装命令都不必再改版本号。
- `engines.dsh` 放宽到 `>=0.2.1-rc.3 <0.4.0`；已在 0.3.0-rc.1 上实测五个注入点全部 `active`。

### 验证

typecheck 0 错 · build exit 0 · `npm test` 239/239 · `self-test` 57/57 · `check:client` ✔

## 0.6.9 — 2026-12-12

### 修复

- **一整理就卡住界面**：近似聚类对每一行都遍历所有簇的所有成员算 Jaccard，7.7k 条要 121 秒；而它是同步调用，跑在宿主进程的事件循环上——这段时间所有 HTTP 请求排队，界面停在「载入历史…」。改成前缀过滤（每行只算一次归一化与 token，按桶内词频排序取前缀，候选从整桶降到前缀命中的几条），判定语义不变。同一库实测 121,527 ms → 359 ms。
- **压缩历史后整机变只读**：`npm run compact` 会移除 `snap/*` 标签，而完整性校验以 `git show snap/<id>` 为基准，引用不存在就抛 RestoreError，所有写入被拒（degraded）。现在先 `rev-parse --verify` 探引用，不在就跳过校验并告警，工作区数据照旧按清单重放。

### 变更

- 整理间隔默认 30 → 60 分钟（`memory.consolidate.intervalMinutes`）。
- `npm run maintain` 收尾做一次 `PRAGMA wal_checkpoint(TRUNCATE)`，避免 WAL 文件持续膨胀。

## 0.6.8 — 2026-12-03

### 修复

- **记忆只增不减**：整理器的修剪阈值（0.15）在一个「所有条目权重都是 0.5」的库里永远达不到，等于从不修剪。现在补上遗忘曲线：超过 30 天没被召回的记忆按 `0.5 × 0.5^步数` 衰减，跌破阈值才标记 forgotten；全程走 journal，可回滚。
- **早期记忆召不回来**：召回候选窗口写死 400 条，库里有 6.4k 条时只有最近 400 条够格参与评分，老记忆等于结构性失忆。放宽到 4,000。
- **换个说法就长出一条新记忆**：建实体前先在同类里做一次相似度比较，字面几乎一致（≥0.9）就折成旧实体的新版本；一小时内新建超过 60 条时门槛降到 0.55，挡住突发写入。不丢内容，只压身份数。

### 变更

- 整理间隔可配：`memory.consolidate.intervalMinutes`，默认 30 分钟（原来写死 24 小时）。
- 新增 `npm run maintain`：命令行跑一轮整理，支持 `--dry-run` / `--json` / `--quiet`。
- 新增 `npm run compact`：压缩快照历史——工作树一个字节不动，只把上万个快照 commit 合成一个，压缩前自动备份 `.git`。

### 验证

typecheck 0 错 · build exit 0 · `npm test` 236/236 · `self-test` 57/57 · `check:client` ✔

## 0.6.7 — 2026-11-30

### 修复

**P1**

- 撤销过的技能会自己长回来：`agent_skill` 删一行就等于"这人从没挂过这个技能"，回灌时本机没有任何"我更新过"的证据，旧快照把它原样插回去，全程无报错
- 销毁的 Agent 会自己回来：`purge` 只写了一份内存状态，四条状态回灌拿不到它，冷启动读到旧快照就把已销毁的人格与会话绑定重新插进库里

### 变更

- 技能墓碑：删除时记下死亡时刻（`skill_tombstone`），比快照新的墓碑拒绝复活；用户重新挂载时清掉墓碑
- Agent 墓碑：`purge` 记下墙钟时刻（`agent_tombstone`），人格与会话绑定的回灌先比对快照时刻
- 技能回灌的守卫从"整块跳过"下沉到逐条：本机更新的行不被改写，同批其它技能仍按对齐语义增删
- 守卫拒绝不再无声：回灌结束时输出一行「跳过 N 行」的聚合告警

### 验证

`npm test` 232/232 · `self-test` 57/57 · `typecheck` 0 错 · `lib/client.js` 211,096 bytes

## 0.6.6 — 2026-11-28

### 修复

**P1**

- 会话绑定的回灌没有时间守卫：`persona_id`（哪个会话归哪个人格）被旧快照无条件覆盖，`last_seen_at` 又被 `MAX` 抬高，事后看时间戳像刚活跃过
- 技能回灌把每一行都盖上"现在"的时间戳且不比较新旧：旧快照会把用户刚关掉的技能重新打开、把刚在别的设备加上的技能删掉

### 变更

- 人格、会话绑定、技能三条回灌路径的 `capturedAt` 现全部由 `manifest.createdAt` 提供；技能行的 `updated_at` 改用快照时刻，不再用本机当前时间

### 验证

`npm test` 224/224 · `self-test` 57/57 · `typecheck` 0 错 · `lib/client.js` 211,096 bytes

## 0.6.5 — 2026-11-24

### 修复

**P1**

- 人格回灌的时间守卫从未生效：人格文件不含 `updatedAt`，回灌退回本机时钟，守卫恒真，旧快照每次同步都把 journal 刚重放出的新人格打回去，且无任何报错
- 回灌的 `capturedAt` 只接了一条路径：运行期同步与冷启动的人格回灌都没传，现统一由 `manifest.createdAt` 提供

### 验证

`npm test` 214/214 · `self-test` 57/57 · `typecheck` 0 错 · `lib/client.js` 211,096 bytes

## 0.6.4 — 2026-11-23

### 修复

**P1**

- 快照回灌覆盖 journal 重放出的新画像 / 新人格：回灌改用快照捕获时刻，画像与人格的 upsert 加时间守卫

**P2**

- `package.json` 带 BOM 导致 `npm run build` 失败、产物缺 `lib/client.js`
- 防投毒：身份覆盖类注入命中时风险下限 0.6，非用户来源进隔离区
- `withGate` 把并发调用误判成嵌套，直接抛错
- Consolidator 的 `journal.append()` 没有 catch，写失败会终止宿主
- `pitfall.record` / `pitfall.promote` 重放没有墓碑守卫，purge 后会被插回来

**P3**

- `POST /identity` 的 `personaId` 未校验
- README 配置表漏 12 项；`clean-ghost` 跨 workspace 误删；`personaOverlap` 空集产生 NaN

### 行为变更

`GET /persona` 的 `name` 为空时返回空串，不再回退成 `agentId`。

### 验证

`npm test` 210/210 · `self-test` 57/57 · `lib/client.js` 211,096 bytes

### 已知问题

测试 harness 用随机端口起服务，可能命中 undici 的黑名单端口（6000、6665–6669 等）导致偶发 `TypeError: Error: bad port`，重跑即过。非本版引入。

## 0.6.3 及更早

见 git 标签与提交历史（`git log v0.6.3`）。
