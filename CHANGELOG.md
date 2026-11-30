# 更新日志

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
