# dsh-shared-memories 架构与分层

> 适用版本：v0.6.22 起。这份文档回答三个问题：**东西都在哪、谁可以依赖谁、新功能该放哪。**
> 约束不是口头约定，`test/architecture.spec.ts` 会逐条检查，违反了 `npm test` 直接红。

## 一、一句话

插件是一个**纯本地**的长期记忆底座：

- **状态**只存在两处：数据根里的 `memory.db`（SQLite，schema v9）和 `journal` 追加日志；快照层只是把数据根里的受管文件复制成带 sha256 manifest 的本地副本，必要时整目录回退（**不依赖 Git，没有 commit/tag/远端/同步**）。
- **提示词**由 `host/prompt/sections.ts` 的 `render*` 纯函数拼出来（人格 + 记忆规则卡片 + 用户画像 + 已确认规则 + 逐轮召回），由 `host/app/prompt-builder.ts` 按 Agent 缓存。
- **控制面**是挂在 `/dsh/shared-memories` 前缀下的一组 HTTP 接口；handler 只解析请求、调领域服务、包响应，业务与 SQL 在 `host/memory/console/**`。**面板**是 `src/client/**` 打包出来的单个浏览器 bundle。
- **组合根**只有 `src/index.ts` 一个，94 行，只做装配，不写业务。

## 二、分层依赖图

箭头表示「可以依赖」；下层永远不知道上层存在。

```
                        ┌───────────────────────────────┐
                        │ client  src/client/**          │  浏览器 bundle（只依赖 shared + client）
                        └───────────────┬───────────────┘
                                        │
┌───────────────────────────────────────▼──────────────────────────────────────┐
│ root    src/index.ts（94 行，薄组合根）  ·  src/config.ts（Schema 定义）        │
└───────────────────────────────┬──────────────────────────────────────────────┘
                                │ 装配
┌───────────────────────────────▼──────────────────────────────────────────────┐
│ app     src/host/app/**        boot / events / runtime / settings /           │
│                                snapshot-coordinator / prompt-builder /        │
│                                auto-distill / api-deps / host-bridge          │
└───────┬───────────────┬───────────────┬───────────────┬──────────────────────┘
        │               │               │               │
┌───────▼──────┐ ┌──────▼──────┐ ┌──────▼──────┐ ┌──────▼──────────────────────┐
│ http         │ │ support     │ │ distill     │ │ snapshot                    │
│ host/http/** │ │ config      │ │ host/distill│ │ host/snapshot/**            │
│ router +     │ │ doctor.ts   │ │             │ │ barrier / engine / restore  │
│ handlers/*   │ │ settings-   │ │             │ │ replay-applier / manifest / │
│ console-     │ │ overrides.ts│ │             │ │ 副本 staging / 延迟重置      │
│ context.ts   │ │             │ │             │ │                             │
└───────┬──────┘ └──────┬──────┘ └──────┬──────┘ └──────┬──────────────────────┘
        │               │               │               │
        ▼               ▼               ▼               ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│ prompt  src/host/prompt/sections.ts   （纯函数：把各状态渲染成提示词段）        │
└───────────────────────────────┬──────────────────────────────────────────────┘
                                ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│ memory  src/host/memory/**   timetree / scoped-query / recall / consolidate / │
│         pitfall / poison / persona-identity / skill-registry / user-profile / │
│         importer / session-policy / merge-agent / prune-noise / memory-tools │
│         console/**（14 文件）  purge/**（6 文件）  rehydrate/**（5 文件）        │
└───────────────────────────────┬──────────────────────────────────────────────┘
                                ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│ storage src/host/storage/**   schema.ts（建表与迁移） · sqlite-driver.ts       │
└───────────────────────────────┬──────────────────────────────────────────────┘
                                ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│ shared  src/shared/**   types / journal / scope / ids / message-source /      │
│         persona-tone / persona-identity / session-policy / skills /           │
│         user-profile / topics / console-api / inscription                    │
└──────────────────────────────────────────────────────────────────────────────┘
```

## 三、依赖矩阵（`test/architecture.spec.ts` 的 `ALLOWED`）

| 分区 | 归类目录 | 允许依赖 |
|---|---|---|
| shared | `src/shared/**` | shared |
| storage | `src/host/storage/**` | shared, storage |
| memory | `src/host/memory/**`（含 `console/**`、`purge/**`、`rehydrate/**`） | shared, storage, memory |
| prompt | `src/host/prompt/**` | shared, memory, prompt |
| snapshot | `src/host/snapshot/**` | shared, storage, memory, snapshot |
| distill | `src/host/distill/**` | shared, memory, distill |
| support | `src/config.ts`、`src/host/doctor*.ts`、`src/host/settings-overrides.ts` | shared, snapshot, support |
| http | `src/host/http/**` | shared, storage, memory, prompt, snapshot, distill, support, http |
| app | `src/index.ts`、`src/host/app/**` | 以上全部 + app |
| client | `src/client/**` | shared, client |

硬约束（都在 `test/architecture.spec.ts`，共 7 条）：

1. **插件代码不得写宿主的 `storages/` 目录**（v0.3.4 幽灵 bug 的守卫，原有）。
2. **分层依赖方向**：低层不得反向依赖高层；相对导入解析到 `.ts/.tsx/index.*` 后对照上表，违反即失败并列出路径。
3. **无循环依赖**：按文件建图做三色 DFS，发现任何环立即失败并打印环路。
4. **只有存储层与 doctor 可以碰 `node:sqlite`**：其它文件出现 `node:sqlite`（剥离注释后）即失败。
5. **客户端不直接依赖 Node 内建模块**：`src/client/**` 不得 `import 'node:*'`。
6. **HTTP handlers 不直接碰数据库、不内嵌 SQL**：`src/host/http/handlers/**` 不得调用 `deps.db()` / `ctx.db`，也不得出现 `SELECT` / `INSERT INTO` / `UPDATE ... SET` / `DELETE FROM` 等语句（守卫按区分大小写的 SQL 关键字匹配，业务函数名如 `updateSettings` 不会误报）。
7. **HTTP handlers 只经 `memory/console/**` 访问业务**：handler 允许 import 的只有 `shared/`、`http/`、`memory/console/` 与支撑模块（`settings-overrides` / `doctor`）；不得绕过领域服务直接 import 存储、快照、蒸馏、提示词或其它 memory 模块。`http/console-context.ts` 是唯一把 `MemoriesApiDeps` 求值成 `ConsoleContext` 的适配点。

> 新增顶层目录/文件时，如果 `zoneOf()` 没有归类，测试同样会失败——先去矩阵里给它一个身份，再写代码。

## 四、各层职责与模块地图

### 4.1 shared（零依赖，宿主与浏览器共用）

纯类型、纯函数、序列化契约。改动会影响两侧，改前先想兼容性。

- `types.ts`：记忆卡/快照/接口的核心类型；`console-api.ts`：控制台接口返回体契约；`scope.ts`、`ids.ts`：作用域与 id 规则。
- `journal.ts`：追加日志记录格式与合并/读取语义；`message-source.ts`：消息来源识别；`inscription.ts`。
- `persona-tone.ts`：人格行为基调、特质渲染、**人格底层身份声明 `PERSONA_FLOOR_LINE`**、**记忆规则卡片规范化 `normalizeRuleCards` 与渲染 `renderRuleCards`**（最多 2 张、每张 ≤ 500 字）。
- `topics.ts`：主题标签（整词匹配英文、中文子串）；`skills.ts`、`user-profile.ts`、`persona-identity.ts`、`session-policy.ts`：各自领域的数据归一化。

### 4.2 storage

- `schema.ts`：`SCHEMA_VERSION`（当前 v9）与全部 DDL、`migrate()`；表：`memory_entity`、`memory_pitfall`、`memory_quarantine`、`audit_log`、`persona_state`（含 `rule_cards`）、`rule_state`、`user_profile`、`persona_identity`、`skill_state`、`session_policy`、`distill_cursor` 等。**加字段必须递增版本并写 `if (from > 0 && from < N)` 迁移块。**
- `sqlite-driver.ts`：对 `node:sqlite` 的最小封装。

### 4.3 memory（领域逻辑，不含 HTTP、不含宿主）

| 模块 | 职责 |
|---|---|
| `timetree.ts` | 时间树（快照时间轴的结构与查询） |
| `scoped-query.ts` | 按 Agent/工作区过滤的查询层 |
| `recall.ts`、`consolidate.ts`、`prune-noise.ts` | 召回、夜间整理（合并/衰减）、降噪 |
| `pitfall.ts`、`poison.ts` | 踩坑记录、防投毒 |
| `persona-identity.ts`、`user-profile.ts`、`skill-registry.ts` | 人格身份、用户画像、技能注册 |
| `session-policy.ts` | 会话策略（是否无痕等） |
| `importer.ts`、`merge-agent.ts` | 导入、Agent 合并 |
| `memory-tools.ts` | 给模型调用的记忆工具（只依赖本层与 shared） |
| `console/**`（14 文件，约 1356 行） | **控制台领域服务**：`context.ts`（`ConsoleContext` 显式依赖契约：db、workspaceId/deviceId、配置读数与各可选回调）、`errors.ts`（`ConsoleError` + `consoleErrorOf`）、`audit.ts`（`auditId`）、`scope.ts`（`scopeOf`/`resolvePersonaIdOf`/`parseTraits`）、`persona.ts`（人格与规则卡片读写校验）、`memories.ts`（记忆卡列表/查询/改情绪/遗忘/编辑）、`quarantine.ts`（隔离区列表/解析/裁决）、`rules.ts`（规则读取/晋升/确认/拒绝/删除）、`skills.ts`、`user-profile.ts`、`identities.ts`、`session.ts`（会话策略与列表）、`state.ts`（`listAgents`/`bootstrapState`）、`purge.ts`。只依赖 shared、本层 store 类型与 `SqlDriver`，**不 import HTTP**。 |
| `purge.ts`（41 行 barrel）→ `purge/{types,orchestrator,journal-cleanup,derived-state,host-logs,atomic-file}.ts` | 「彻底删除」编排：删库行、清 journal、清派生状态文件、清宿主日志、原子替换工具 |
| `rehydrate/{state-read,persona-rehydrate,persona-identity-rehydrate,skill-rehydrate,user-profile-rehydrate}.ts` | 从数据根 JSON 文件回灌到 DB（供恢复流程使用） |

> 历史：`rehydrate/*` 原在 `host/prompt/`，v0.6.18 迁到 `host/memory/rehydrate/`——它们做的是写库，属于 memory，不属于「渲染提示词」的 prompt 层。`host/prompt/` 现在只剩 `sections.ts`。v0.6.20 又把原先散在 HTTP handlers 里的 SQL 与校验下沉到 `memory/console/**`，`http/` 不再直接写 SQL。

### 4.4 prompt

`sections.ts` 是**唯一**把状态变成提示词文本的地方：

- `loadPersona` / `loadRules` / `loadUserProfile` 等读取函数；
- `renderPersona`（标题、底层身份声明、称呼、特质、行为基调、末尾规则卡片块）、`renderRules`、`renderUserProfile`、`renderMemorySection` 等纯函数；
- `SECTION_NAMES` / `SECTION_ORDERS`：段名与顺序契约。

约定：这里不做 SQL 业务判断（它调 memory 层读），也不认识 HTTP/宿主。

### 4.5 snapshot

| 模块 | 职责 |
|---|---|
| `barrier.ts` | `RestoreBarrier`：启动恢复闸门（`cold → pulling → verifying → replaying → ready / degraded`），未 ready 拒绝写入 |
| `engine.ts` | `SnapshotEngine`：capture（收集受管文件并复制到暂存目录、写 manifest v2）→ commit（校验 sha256 后整目录原子改名进 `snapshots/<id>/`）→ rotate（按时间保留最新 N 份）；本地回滚 `rollback()`（先拍保护快照，再恢复文件、截断 journal、写延迟重置标记）。标记未消费前拒绝新快照（`rollback-pending`，见 §5.3） |
| `restore.ts` | `RestoreEngine`：开机恢复 `restoreOnBoot()`、`retry()`、`verifyAndReplay()`（校验当前本地副本的 sha256、schema、重放 journal、回灌 JSON 状态、完整性检查）；导出 `snapshotIdOf()` 兼容辅助 |
| `replay-applier.ts` | `ReplayApplier`：逐条把 journal 记录应用到 DB（从 restore.ts 拆出，788 行） |
| `manifest.ts` | 本地副本 manifest v2 的规范化/读写/校验辅助（manifest 与 `files/` 同目录存放，不写回工作区） |

`restore.ts` 通过 `export { ReplayApplier }` 保持既有导出面（`test/purge.spec.ts`、`test/manifest-drift.spec.ts` 等依赖）。

### 4.6 distill

`service.ts` 调度、`jobs.ts` 作业状态、`chunker.ts` 分块、`cursor.ts` 水位、`extract.ts` 提炼、`messages.ts` 消息读取。依赖 shared + memory。

### 4.7 http（控制面）

- `deps.ts`：**依赖契约** `MemoriesApiDeps`（接口返回体 `SettingsPayload`、`WebServerLike`、`ConnectionLike` 均在此）。`WebServerLike.register` 的路由鉴权声明同时兼容两代宿主：`auth: 'required'`（DSH 0.4 读取）+ `policy: 'token-write'`（旧宿主读取）。
- `console-context.ts`（约 31 行）：**唯一适配点**，`consoleContext(deps)` 把 `MemoriesApiDeps.db()` 求值一次、连同其它 accessor/回调装进 `ConsoleContext`；领域函数不 import HTTP，HTTP 只在这里接触依赖接口。
- `router.ts`：`API_PREFIX = '/dsh/shared-memories'`；`ROUTES` 汇总各域 `RouteDefinition[]`（37 条）；`dispatch()`：
  1. 解析 URL/pathname/method；
  2. 旧宿主兼容：若 `deps.connection.requestRejection` 还存在则调用（403 保留 403，其余 401 `unauthorized`）；DSH 0.4 已移除该方法，由宿主 `webServer` 按路由的 `auth: 'required'` 做鉴权（默认即 required）；
  3. `ROUTE_TABLE` 查 (method, path)，未命中 404；
  4. 调 handler；异常经 `errors.ts` 的 `statusOf`/`describe` 统一映射（含领域层 `ConsoleError` 的 status/code）；最外层 `registerRoutes` 兜底 500 `internal-error`。
- `respond.ts`：`ok`/`sendJson`/`readJson`/`readBody`/`reqStr`/`str`/`num`（`auditId` 从 `memory/console/audit.ts` re-export）；`errors.ts`：`ApiError` 与原样保留的 HTTP 错误映射；`scope.ts`（8 行）：只剩对 `memory/console/scope.ts` 的兼容 re-export，零 SQL。
- `routes.ts`（15 行）：**公共 barrel**，只导出 `WebServerLike, ConnectionLike, SettingsPayload, MemoriesApiDeps`（type）与 `API_PREFIX, registerRoutes, listAgents`。外部（`index.ts`/测试）只认这个路径。
- `handlers/*`（17 个文件，共约 705 行，按域分）：`state`、`doctor`、`restore`、`save`、`memories`、`snapshots`、`quarantine`、`rules`、`persona`、`identities`、`user-profile`、`skills`、`session`、`distill`、`purge`、`settings`、`importer`。每个域导出 `方法 / 路径 / 处理函数` 定义，handler 只做「解析参数/请求体 → `barrier.assertWritable`（需要时）→ 调 `consoleContext(deps)` + `memory/console/**` 领域函数（或 deps 里的基础服务）→ 包 `{ok,data}`」；不写 SQL、不做业务判断。
- 既有端点清单（方法 + 路径）：`GET /state`、`GET /doctor`、`POST /restore/retry`、`POST /save`、`GET /memories`、`POST /emotion`、`POST /memory/forget`、`POST /memory/edit`、`GET /snapshots`、`POST /snapshots/rollback`、`GET /quarantine`、`POST /quarantine/approve`、`POST /quarantine/destroy`、`GET /rules`、`POST /rules/promote|confirm|reject|delete`、`GET /persona`、`POST /persona`、`GET /identity`、`POST /identity`、`GET /user-profile`、`POST /user-profile`、`GET /skills`、`POST /skills`、`GET /session-policy`、`POST /session-policy`、`GET /sessions`、`GET /session-policies`、`POST /distill`、`GET /distill/job`、`POST /purge`、`POST /import`、`GET /settings`、`POST /settings`。`POST /snapshots/pin` 已下线（返回 404 `not-found`）。

### 4.8 support 与 config

- `src/config.ts`：`Config` 的 Schema 与默认值。当前分组只剩：`repo`（path / workspaceRoot）、`snapshot`（keep=3 / triggers{interval,idle,shutdown,manual} / includeSessionLogs（兼容字段，已不读会话日志）/ maxBytes / intervalSec / idleDebounceSec）、`restore`（blockUntilReady / timeoutMs / verifyHashes）、`isolation`、`identity`、`persona`、`poison`、`memory`。**没有 Git 配置、没有 `sync`、没有 `conflict`、没有 `restore.offlinePolicy`、没有 `repo.remote/branch/deviceId/autoInit/author* /timeoutMs`，也没有 `snapshot.pinProtected`。**
- `src/host/doctor.ts`：自检报告（读 `memory.db` 需要 `node:sqlite`，是唯一例外）；`scripts/doctor.mjs` 是 CLI 入口。
- `src/host/settings-overrides.ts`：设置页覆盖层 `<数据根>/settings-overrides.json`；`SPECS` 只含 4 项可即时生效的设置：`snapshot.intervalSec`（自动快照间隔，秒）、`snapshot.keep`（保留份数）、`memory.consolidate.intervalMinutes`（整理间隔）、`isolation.allowGlobalSearch`（全局检索）。

### 4.9 app（组合根拆出来的 9 个文件，2208 行）

| 文件 | 职责 |
|---|---|
| `runtime.ts`（137） | `Runtime` 类型与 `createRuntime(config)`：一次装配的可变状态（`snapshots`、`restore`、`promptCache` Map、定时器等），**没有模块级可变状态**，全部挂在 runtime 或闭包里 |
| `host-bridge.ts`（267） | 宿主最小接口 `SharedHost`、`lookupService`、会话读取、`detachSessionFromWorkspaces`；**不依赖任何 app 模块** |
| `settings.ts`（114） | `settingBaseline`、`applyOverrideValues`、`readSettings`、`updateSettings`（先落盘再套用；`snapshot.keep` 走 `applyKeep` 即时生效；间隔变化经注入回调重挂定时器） |
| `snapshot-coordinator.ts`（184） | `journalPrint`、`snapshotNow`、`maybeConsolidate`、`startIntervalTimer`、`applyInterval`、`clearIntervalTimer`；负责空闲防抖/关机/手动触发流 |
| `prompt-builder.ts`（424） | `buildPrompt`、`refreshPrompt`、逐轮 `recallSection` 与各类 collect/read 辅助；按 Agent 缓存提示词 |
| `auto-distill.ts`（192） | 自动/手动提炼调度、`chunkText` 等 |
| `api-deps.ts`（330） | `createApiDeps(...)` 组装 `MemoriesApiDeps`（把各服务方法接到 HTTP 层） |
| `boot.ts`（217） | 异步启动恢复编排：`applyPendingDerivedReset`（有回滚标记才清派生库）→ 开库 → 迁移 → Journal → TemporalTree/ScopedQuery → `RestoreEngine.restoreOnBoot()` → ready/degraded；失败 `barrier.fail('boot-failed', error)` |
| `events.ts`（352） | `registerHostEffects`：HTTP 注册、`host.on` 事件组（`agent/created`、`session/flush`、`agent/disposed` 等）、信号、清理 disposer |

app 内的依赖方向：`host-bridge`（无）← `runtime`/`settings`/`snapshot-coordinator`/`prompt-builder`/`auto-distill` ← `boot`/`api-deps` ← `events` ← `index.ts`。**`events.ts` 是唯一把 `apiDeps` 与 `prompt-builder` 等接起来的地方**；`host-bridge` 不得反向 import。

### 4.10 root：`src/index.ts`（94 行）

只做四件事：

1. `export const name = PLUGIN_ID`、`export const inject = ['systemPrompt']`（`webServer`/`tools` 是可选服务，由 `host.inject([...])` 局部注入，缺了不拖垮 headless/sdk profile）。
2. `export { Config }`；兼容导出 `buildPrompt`、`detachSessionFromWorkspaces`。
3. `apply(ctx, config)`：`createRuntime` → `createSettingsController`（套用 overrides）→ 立刻建 `RestoreBarrier`（cold，先拒写）→ `createSnapshotCoordinator` → `host.effect(() => { void boot(...); return registerHostEffects(...) })`。
4. 装配顺序原样保留：**先闸门、后设置 overlay、再协调器、再启动恢复与事件注册**。

### 4.11 client（浏览器 bundle，不 import `node:*`）

入口 `src/client/index.ts` 注册面板；`api.ts` 是唯一网络层（`request()` 抛 `ApiFailure extends Error`，带 `code`/`message`/`data`）；`state.ts` 是 store；`styles.ts` 只负责把 `styles/*` 的 9 段 CSS 按顺序拼成 `CONSOLE_CSS`（`installConsoleStyles`）。

| 目录 | 内容 |
|---|---|
| `client/rules/`（5） | `rules.tsx` 保留 `RulesView` 与全部状态/副作用/API 调用；`persona-card.tsx`、`persona-dialog.tsx`、`prompt-preview.tsx`（`PersonaPrompt`/`renderPersonaMarkdown`）、`rule-card-picker.tsx`、`rule-cards.tsx` |
| `client/skills/`（3） | `skills-view.tsx`（独立顶层「技能」页：库连接状态、指标、已绑定卡片、启停/移除/添加）、`skill-picker.tsx`（从 DSH 已安装技能库选择并绑定）、`skill-meta.ts`（来源标签与卡片元数据） |
| `client/panel/`（5） | `panel.tsx` 保留 `createPanel`/`Panel`/`PanelSkeleton`；`nav.tsx`、`agent-switcher.tsx`、`overview-view.tsx`、`panel-booting.tsx`、`quarantine-view.tsx` |
| `client/memory/`（7） | `memory-list.tsx` 保留 `MemoryView`；`grouping.ts`、`palette.ts`、`memory-overview.tsx`、`memory-filters.tsx`、`memory-card.tsx`、`emotion-dialog.tsx`、`edit-text-dialog.tsx` |
| `client/styles/`（9） | `tokens.ts`、`layout-controls.ts`、`states-overlays.ts`、`menus-feedback.ts`、`session-animation.ts`、`host-shell.ts`、`typography-settings.ts`、`prompt-cards.ts`、`skills-page.ts` |

CSS 段的约束：段内是纯静态模板字符串（不含反引号、`${`、反斜杠）；改样式请直接改对应段文件，顺序在 `styles.ts` 固定。

## 五、关键数据流

### 5.1 启动

```
index.apply()
  ├─ createRuntime(config)                     ← runtime.ts
  ├─ createSettingsController(...)             ← settings.ts：loadOverrides → applyOverrideValues（含 applyKeep）
  ├─ new RestoreBarrier(...)                   ← barrier.ts：状态 = cold，写入一律被拒
  ├─ createSnapshotCoordinator(...)            ← snapshot-coordinator.ts
  └─ host.effect(() => {
        void boot(host, runtime, config, barrier, warn, startIntervalTimer)   ← boot.ts（异步）
        return registerHostEffects(...)                                        ← events.ts
     })
boot(): applyPendingDerivedReset（有回滚标记才清派生库）→ 开 memory.db → schema.migrate() → 身份回填 backfillPersonaIdentities
        → new Journal → TemporalTree → PoisonGuard → SnapshotEngine / RestoreEngine
        → Importer / PitfallStore / Consolidator / SkillRegistry / UserProfileStore /
          PersonaIdentityStore / SessionPolicyStore / mergeOrphanAgents / DistillService / DistillCursor
        → RestoreEngine.restoreOnBoot()
             pulling → verifying → replaying → ready（或失败 → degraded + barrier.fail；整体异常 → barrier.fail('boot-failed')）
        → ready 后：realignClock → pruneNoiseMemories（噪声清理）→ refreshPrompt（重建提示词缓存）
          → 若 snapshot.triggers.interval 为真则 startIntervalTimer()
```

`agent/created` 会 `await barrier.wait()`——恢复完成前不把半成品状态给模型用。

### 5.2 快照（纯本地）

`session/flush`（空闲防抖，`snapshot.idleDebounceSec`）、`agent/disposed`（去抖合并）、`SIGINT/SIGTERM`、定时器（`snapshot.intervalSec`）、手动 `POST /save` → `snapshotNow(trigger)` → `SnapshotEngine.capture → commit → rotate`。快照只打包受管文件（journal、persona/rules/skills/user-profile/identity/quarantine 等），**不读工作区会话日志、不包含 `memory.db*`**；副本放在 `snapshots/<id>/files/`，manifest v2 写各文件 sha256/大小/来源类型。`commit()` 校验暂存文件后整目录改名，失败会丢弃暂存；`rotate()` 只保留最新 `snapshot.keep`（默认 3）份。**没有 commit、tag、push 或任何 Git 子进程**。快照目录名 `YYYYMMDDTHHMMSSZ-<deviceId>` 只用于本地副本与 journal 分片定位。

### 5.3 恢复与回放

`RestoreEngine.restoreOnBoot()`：

1. `transition('verifying')`；
2. `verifyAndReplay()`：校验最新本地副本每个文件的 sha256（`restore.verifyHashes`）→ `#verifySchema` → 把副本里的受管文件对齐到数据根（幂等覆盖）→ `journal.readMerged()` 全量重放 → `ReplayApplier` 应用每条记录（`persona.update`、规则、实体、墓碑、`agent.purge` 等）；
3. `rehydrate/*` 从数据根 JSON 把人格/技能/画像/身份回灌 DB；
4. `#integrityCheck` → `markReady()`；
5. 任一步失败 → `barrier.fail(code)` → 面板显示 degraded 横幅，`POST /restore/retry` 调 `RestoreEngine.retry()` 重新走一遍。

**回滚的延迟重置**：Windows 上不能删运行中的 SQLite 文件（被当前进程锁住）。回滚先在 `journal.withGate()` 写闸门内复制一份 `pre-rollback` 保护快照（记录 `safetySnapshotId`），把目标副本里的受管文件复制回数据根、截掉回退点之后的 journal（通过 `appendWithinGate({ op:'journal.truncate', truncateSeq, cutAt })` 写截断墓碑，**显式走内部放行，避免普通 `append` 在闸门口自等死锁**），再写 `.derived-reset-pending` 标记并返回；整个过程中不删 `memory.db*`。标记存在时 `capture()` 抛 `rollback-pending`（手动/定时/关闭快照都拒绝，HTTP `/save` 返回 400），避免把旧状态再拍进去。下次启动由 `boot.ts` 在打开数据库**之前**调 `applyPendingDerivedReset(root)`：只有存在标记才清理 `memory.db*` 派生文件及 WAL/SHM，随后 `journal.readMerged()` 全量重放重建；没有标记时完全不碰已有派生库。

### 5.4 提示词

- 事件 `registerHostEffects` 里通过 `systemPrompt` 注册 `shared-memories:persona-and-rules` 段，回调 `runtime.promptCache.get(agentId) ?? buildPrompt(runtime, config, agentId)`。
- `buildPrompt` 调 `prompt/sections.ts`：`renderPersona`（含底层身份声明 + 规则卡片块，卡片与人格同属底层约束）→ 用户画像 → 已确认规则/经验 → 逐轮召回（`recallSection`）。
- 任何写入人格/卡片/规则/画像之后（`setPersona`、规则确认等）调用 `refreshPrompt(agentId)` 立刻重建缓存；**不用重启、不用重开会话**。
- 渲染是纯函数：`prompt-preview.tsx` 在面板右侧展示的就是 `renderPersonaMarkdown` 的输出；改提示词文案只改 `shared/persona-tone.ts` 与 `host/prompt/sections.ts`，不要在前端另写一份。

### 5.5 HTTP 请求

```
webServer（prefix '/dsh/shared-memories'，单条注册；DSH 0.4 按路由 auth:'required' 鉴权，默认即要求登录态）
  → router.dispatch()
      1. URL 解析
      2. 旧宿主兼容：deps.connection.requestRejection(req)（401/403；0.4 已无此方法则跳过）
      3. ROUTE_TABLE[method][path] → handler(ctx)   ← handlers/*.ts（仅解析参数）
      4. consoleContext(deps) → memory/console/** 领域函数（SQL/校验/审计都在领域层）
      5. 异常 → errors.statusOf / describe → {ok:false,error:{code,message}}
```

修改/新增接口的标准做法：

1. 在 `src/host/http/handlers/<域>.ts` 里加 `{ method, path, handle }`（或新建域文件并加进 `router.ts` 的 `ROUTES`）；
2. handler 只做解析/闸门/包装，业务调用 `consoleContext(deps)` 得到的 `memory/console/**` 领域函数（或 `deps` 暴露的基础服务）；需要新服务方法时：**先到对应领域层实现（控制台业务放 `memory/console/<域>.ts`，需要 DB 访问就通过 `ConsoleContext.db: SqlDriver`）→ 必要时在 app 的 `api-deps.ts` 接线 → 在 `deps.ts` 声明签名**；
3. 领域函数抛 `ConsoleError(code, message, status)`（由 `http/errors.ts` 映射）；HTTP 层自身错误用 `ApiError`；需要注意写闸门的先 `deps.barrier.assertWritable('<reason>')`；
4. 新增/修改导出面时让 `routes.ts` barrel 保持不变或同步更新，测试只从 `routes.ts` 导入。

### 5.6 客户端

`state.ts`（store：视图、Agent、筛选、toast）→ `panel.tsx`/`memory-list.tsx`/`rules.tsx`/`skills/skills-view.tsx`/`settings.tsx` 等视图组件 → 子组件在各自子目录；网络统一经 `api.ts`；样式来自 `CONSOLE_CSS`。**客户端只能 import `src/shared/**` 与 `src/client/**`。**

## 六、新功能放哪：决策表

| 你要做的事 | 放哪 | 不要放哪 |
|---|---|---|
| 新数据表 / 字段 | `host/storage/schema.ts`（递增 `SCHEMA_VERSION` + 迁移块） | 其它任何地方执行 DDL |
| 新的领域规则（合并、召回、衰减、清理） | `host/memory/` 对应模块或新文件 | http handler、app、client |
| 控制台业务（列表 SQL、校验、裁决、编辑、规则/人格/画像读写） | `host/memory/console/<域>.ts`（显式依赖 `ConsoleContext`） | http handler 里写 SQL 或 if/else 业务 |
| 新提示词段/文案 | `host/prompt/sections.ts` + `shared/persona-tone.ts` | client 里另写一份文案 |
| 新设置项 | `host/settings-overrides.ts` 的 `SPECS` + `host/app/settings.ts` + `host/http/handlers/settings.ts`（+ client `settings.tsx`） | 只改 config 默认值而不接覆盖层 |
| 新 HTTP 端点 | `host/http/handlers/<域>.ts` 导出路由定义（只解析 + 调用），登记到 `router.ts`；领域逻辑加到 `host/memory/console/<域>.ts`；deps 签名加到 `deps.ts`，实现接线在 `host/app/api-deps.ts` | 直接把 SQL 或业务逻辑写进 handler |
| 新定时/事件行为 | `host/app/events.ts`（注册）或 `host/app/snapshot-coordinator.ts`（定时/快照） | 在 `index.ts` 里堆代码 |
| 启动步骤 | `host/app/boot.ts` | 散落在 apply 里 |
| 快照/回滚语义 | `host/snapshot/engine.ts`（改动谨慎，保持 `SnapshotResult` 兼容） | 在别处直接写 `snapshots/` 或复制数据根 |
| 回放 journal 新记录类型 | `host/snapshot/replay-applier.ts` + `shared/journal.ts` 的类型 | restore.ts 里再塞 if |
| 新 UI 视图 | `src/client/` 视图组件（大视图按目录拆子组件） | 把新状态塞进模块级变量 |
| 宿主接口适配 | `host/app/host-bridge.ts`（保持不反向依赖 app）；HTTP 控制面的依赖转接在 `host/http/console-context.ts` | 在业务层里到处 `import` 宿主类型 |

**三条红线**：① 低层不 import 高层（`architecture.spec.ts` 检查）；② 业务判断与 SQL 不进 HTTP handler（领域服务在 `memory/console/**`）、不进 React 组件；③ 客户端不 import Node 内建模块、不访问磁盘。

## 七、v0.6.18 重构前后规模

| 文件 | 拆分前 | 拆分后 | 迁到 |
|---|---:|---:|---|
| `src/index.ts` | 2011 | **94** | `src/host/app/`（9 文件 2208 行） |
| `src/host/http/routes.ts` | 1569 | **15**（barrel） | `src/host/http/`（23 文件 1992 行） |
| `src/host/snapshot/restore.ts` | 1211 | **445** | +`replay-applier.ts` 788 |
| `src/host/memory/purge.ts` | 950 | **41**（barrel） | `src/host/memory/purge/`（6 文件 992 行） |
| `src/client/rules.tsx` | 920 | **350** | `src/client/rules/`（5 文件 682 行） |
| `src/client/panel.tsx` | 870 | **340** | `src/client/panel/`（5 文件 592 行） |
| `src/client/memory-list.tsx` | 821 | **313** | `src/client/memory/`（7 文件 614 行） |
| `src/client/styles.ts` | 1920 | **62** | `src/client/styles/`（v0.6.18 时 8 文件 1919 行；v0.6.21 增 `skills-page.ts`，9 文件） |
| `src/host/prompt/*-rehydrate.ts` 等 5 文件 | — | — | `src/host/memory/rehydrate/`（5 文件 610 行） |
| `src/host/snapshot/engine.ts` | 899 | 899（未动） | — |

行为等价性验证：重构前后门禁 `npm run typecheck`（host + client）、`npm test`（230 条，新增 `architecture.spec.ts` 5 条守卫）、`npm run self-test`（56 条）、`npm run check:client`、`npm run build` 全部通过；HTTP 层另做了旧构建 vs 新构建 758 项请求/响应断言差分，客户端 `CONSOLE_CSS` 字节级一致（sha256 同）。

### 7.1 v0.6.20 二轮解耦前后规模

| 位置 | 之前 | 之后 | 去向 |
|---|---:|---:|---|
| `src/host/http/handlers/*`（17 文件） | 约 1880 行（含 SQL/校验/响应混合） | **705** 行（仅解析 + 调领域 + 响应） | — |
| `src/host/http/**` 全部 | 约 1992 行 | 约 1274 行（7 文件 569 + handlers 705） | — |
| `src/host/memory/console/**` | — | 新增 14 文件、1356 行 | 控制台领域服务（人格/记忆/隔离/规则/技能/画像/身份/会话/状态/彻底删除） |
| `src/host/http/console-context.ts` | — | 新增 31 行（含注释） | `MemoriesApiDeps → ConsoleContext` 唯一适配点 |
| `src/host/snapshot/engine.ts` | 951 行 | 721 行 | v0.6.22 改为纯本地副本快照（去 Git、manifest v2、延迟重置守卫） |

验证：`npm test` **252 / 252** 全通过（含新增 `test/console-domain.spec.ts` 8 条、`test/compat-dsh-0-4.spec.ts` 7 条、`test/rollback-reset.spec.ts` 2 条与 `test/architecture.spec.ts` 7 条守卫）；37 条路由/响应形状保持不变。

## 八、运维与排查速查

- 运行 `npm test` 时 `pretest` 会 tsc 到 `.test-build`；**tsc 不会删旧产物**，若删过/改过测试文件名，先 `Remove-Item -Recurse -Force .test-build` 再跑。
- `npm run self-test`：同一数据根做冷启动回放与篡改检测（56 条断言）。
- `npm run doctor` / 面板「全局总览」：读 `host/doctor.ts` 报告。纯本地模式：不再检查远端、分支、时钟偏移、无痕闸门。
- 数据都在 `repo.path`（默认 `~/.dsh/shared-memories`）：`memory.db`、`journal/`、`snapshots/`、`state/`、`persona/`；没有 `.git` 目录也能完整运行，备份/迁移时整个数据根连同 `snapshots/` 一起拷走即可。
- 设置页覆盖文件：`<数据根>/settings-overrides.json`（先写 `.tmp.<pid>.<ts>` 再 rename；写失败整批拒绝）。
- 构建：`npm run build` = host tsc + client tsc + `scripts/wrap-client.mjs`（产出 `lib/client.js` 外壳 + 外置 react/宿主包）。删除旧 `lib/` 后重建可避免残留过期编译产物。
