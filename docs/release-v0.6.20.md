# v0.6.20 — 适配 DSH 0.4 · 二轮分层解耦 · 回滚修复

这一版做了三件大事：让插件真正跑在 **DeepSeek Harness 0.4.0-rc.1** 上、把 HTTP 层残留的 SQL 与业务逻辑继续下沉、修好 Windows 下「回滚后派生库被锁、重启崩溃」的问题。全部改动都在真实 0.4.0-rc.1 宿主、真实面板、真实模型会话上实跑验收过，不是只跑单测。

## 适配 DSH 0.4

- **安装清单**：顶层 `engines.dsh`、`dsh.engines.dsh`、`peerDependencies["@deepseek-ai/dsh"]` 统一声明 `>=0.4.0-rc.1 <0.5.0`。宿主不再报 `incompatible-version`，插件正常加载、面板正常出现。
- **蒸馏请求走新 LLM 协议**：`src/host/app/host-bridge.ts` 改为 `{ provider, model, system, messages:[{ role:'user', content:[{ type:'text', text }] }] }`，默认模型取 `agentDefaultModel.currentSelection()`；只拼接 `text-delta` 正文；遇到 `finish.reason.kind = 'error' | 'aborted'` 抛错，不再把半截输出当成功；补了无默认模型/无正文/空正文的明确报错。
- **消息提取适配嵌套结构**：`src/host/distill/messages.ts` 的 `eventsToTurns` 现在从 `data.message` 读 `system/message`、`developer/message`（0.4 的事件形状），用户/助手消息仍兼容。
- **会话归档事件**：0.4 的 `workspace/session-stop` 改为携带 `{ sessionIds: [...] }`，并新增 `workspace/session-archived`。现在优先监听归档事件（它才是「会话已经落盘」的时机），旧宿主仍回退到 stop，去重后再触发后台蒸馏；删除会话不会误触发。
- **工作区解绑**：`detachSessionFromWorkspaces` 适配 0.4 的顶层 `workspaceRegistry.unarchiveSession(sessionId)`，再逐个工作区 detach；旧宿主保持原路径。
- **Web 路由鉴权**：`src/host/http/router.ts` 同时声明 `auth: 'required'`（0.4 读取的字段）与旧的 `policy: 'token-write'`（老宿主读取的字段），多版本都能正确要求登录态。
- **客户端会话切换**：`src/client/index.ts` 的 `inject` 增加 `sessions`，不再因为 0.4 下 `api.sessionActive()` 没有稳定结果而卡在初始化、面板不跟随当前 Agent。
- **其它接口对齐**：`POST /rules/confirm` 返回前端需要的 `RuleItem` DTO；`POST /tools` 写入记忆后回调 `refreshPrompts` 重建提示词缓存；`memory-tools` 增 `onChanged` 通知；快照回滚响应文案与新恢复机制一致。

## 修复 · Windows 下回滚后重启失败

旧实现回滚时直接删除运行中的 `memory.db`：Windows 上 SQLite 文件被当前进程锁住，删除失败；旧快照被 checkout 回来或残留半状态，重启时可能报数据库锁/损坏。现在：

- 回滚只写入**延迟重置标记**，提交 revert，不碰运行中的派生库；
- 在标记被消费前，手动/定时/关闭快照都会被拒绝（`rollback-pending`），避免把旧状态再次拍进快照；
- 下次启动时、**打开 SQLite 之前**先清理 `memory.db` 及 WAL/SHM 派生文件，再从完整 journal 全量重放重建；没有标记时绝不触碰已有派生库；
- 回滚接口明确提示「下次重启自动重建，重启前暂停新快照」。

## 二轮分层解耦

v0.6.18 拆完了大文件，但 HTTP handlers 仍直接写 SQL。这一版把控制面业务继续下沉到领域层：

- 新增 `src/host/memory/console/**` 领域服务模块，统一承接控制台的查询、校验、写入与审计；
- `src/host/http/handlers/**` 只保留「解析请求 → 调用领域函数 → 包装响应」，不再直接 SQL、不再持有数据库语句；37 条路由的路径、方法、状态码、错误码、响应形状全部保持不变；
- 架构守卫新增 2 条（共 7 条）：HTTP handlers 不得直接调用 `deps.db()` 或出现 SQL 语句；新增源文件必须落在分层允许的区域；
- `docs/ARCHITECTURE.md` 更新到 v0.6.20：新模块地图、依赖方向、数据流与新增功能放置指南。

## 测试与验证

- 单元/集成：`npm test` **252 / 252** 全通过（含新增 `test/compat-dsh-0-4.spec.ts`、`test/rollback-reset.spec.ts`、`test/console-domain.spec.ts` 与 7 条架构守卫）。
- `npm run self-test` 56 / 56、`npm run typecheck`（host + client）、`npm run build`、`npm run check:client`、`npm run preview:build` 全部通过。
- **真实 DSH 0.4.0-rc.1 实机回归**：在隔离的 `DSH_HOME` 与独立 profile/端口上启动真实宿主，插件正常加载；逐个实跑了面板所有标签页、新会话创建与切换、人格与规则卡片保存并即时注入模型、注入后模型回答确实遵守人格与规则、记忆工具的写入/检索/统计/分类/隔离、手动快照、回滚并重启重建、规则晋升确认、身份/技能/画像/设置/导入/彻底销毁等。隔离环境未触碰你的真实 profile 与真实记忆库。

## 升级

更新到 0.6.20 后重启 DSH 即可，无需改配置；数据库 schema 无变化。建议升级前用面板「手动保存」留一个快照。
