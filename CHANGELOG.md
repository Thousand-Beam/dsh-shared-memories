# 更新日志

## 0.6.22 — 2026-12-29

### 破坏性变更 · 快照回归纯本地副本

- **彻底移除快照对 Git 的依赖**：删除 `src/host/snapshot/git.ts` 与全部 `ExecGitRunner`/`git add`/`git commit`/tag/push/远端调用；快照现在是数据根里的普通文件副本——`snapshots/<id>/files/` + 自带 sha256/字节数/类型的 `manifest.json`（格式 v2）。不要求机器装 Git，也不再碰 `.git`。
- **配置精简**：删 `repo.autoInit`、`repo.authorName`、`repo.authorEmail`、`repo.timeoutMs`、`snapshot.pinProtected`；`snapshot.keep` 默认由 5 降到 **3**。`snapshot.includeSessionLogs` 只作为兼容字段保留，已明确不读取工作区会话日志。
- **Pin 下线**：`POST /snapshots/pin` 返回 404 `not-found`；界面/客户端不再显示 commit、tag、Pin、Pushed 等 Git 概念，只保留身份、触发原因、文件数、体积与时间。
- **快照内容明确为受管状态**：journal（记忆时间树真相源）、`persona/`、`rules/`、`state/` 下的技能/画像/身份/总览、隔离区记录等；**不再打包 `memory.db*`，也不读工作区会话上下文**。每份写入后仍按文件名、大小和 sha256 校验；暂存目录校验通过才整目录改名提交，失败会清理暂存。
- **旧 Git 快照（manifest v1）**：读取端只忽略、不迁移、不删除；升级后旧 `snapshots/<id>` 不会出现在时间轴里。想保留当前状态，升级后点一次「手动保存」生成新的本地副本即可；确认不需要旧的 Git 快照/`.git` 后，可自行删除它们（插件不会自动动它们）。

### 修复与可靠性 · 回退

- 回退前先拍 `pre-rollback` 保护快照（返回 `safetySnapshotId`），再用副本覆盖受管文件，并在 `journal.withGate()` 写闸门内追加 `journal.truncate` 墓碑截断回退点之后的记录。
- 修复回退时写截断墓碑与写闸门自等导致 `/snapshots/rollback` 永不返回的死锁：新增显式的 `journal.appendWithinGate()` 仅供闸门内部使用，普通 `append()` 依然在闸门外排队（回归测试覆盖「闸门内写入挂起直到释放」与「回退 1.5 秒内返回并留下墓碑」）。
- 回退不再试图删除运行中的 `memory.db*`：改由 `applyPendingDerivedReset(root)` 在下次启动打开库之前清理 `memory.db`/`-wal`/`-shm` 并全量重放 journal；无标记时绝不碰已有派生库。重启前 `/save` 返回 400 `rollback-pending`，界面明确提示需重启生效。
- 恢复闸门状态不再经过 `pulling`，开机直接进入 `verifying → replaying → ready`；`RestoreEngine` 会先对齐 `manifest v2` 副本的受管文件再重放 journal。
- `doctor` 改为检查本地副本快照（manifest v2、文件数、完整性）与派生库/日志状态，不再报告 Git 仓库字段；CLI `scripts/doctor.mjs` 去掉 remote 参数。

### 测试与文档

- 重写 `test/manifest-drift.spec.ts`（副本篡改/缺文件/文件消失）、`test/rollback-reset.spec.ts`（保护快照、标记、派生库清理、无标记不碰库、回退写墓碑不死锁）、`test/doctor.spec.ts`、`test/routes.spec.ts` 中快照/Pin 相关用例，并适配 `scripts/self-test.mjs` 的纯本地回放流程。
- `npm test` **261 / 261**、`npm run self-test` 56 / 56、`npm run typecheck`、`npm run build`、`npm run check:client`、`npm run preview:build` 全部通过。
- 隔离的 DSH 0.4 宿主实测：手动保存 → 改人格/规则 → 回退（返回保护快照，磁盘恢复旧人格）→ pending 时 `/save` 拒绝 → 重启消费标记、`memory.db` 重建、人格回到回退点、可继续新快照；全程未触碰真实 profile/真实记忆库。

## 0.6.21 — 2026-12-29

### 新增 · 技能库连接

- **从 DSH 已安装技能库里挑技能**：读取宿主当前可用的技能目录（`skills.list(agentId)`，读不到时页面降级显示「技能库不可用」，不会 500），绑定到当前 Agent 后随人格、规则一起进入系统提示。
- **停用也如实告知模型**：已停用技能仍以 `已停用` 标注进入提示词，提醒模型不要调用；卡片文案同步改为「已停用 · 系统提示中标记为停用」。
- **即时生效**：绑定、启停、移除都会写入事件日志与 `agent_skill`，经 `refreshPrompts` 立刻重建提示词缓存，不用重启、不用重开会话。
- 控制台接口 `GET /skills` 返回 `view`（当前绑定 + 已安装目录），`POST /skills` 支持 `bind` / `toggle` / `unbind`，非法请求继续在 HTTP 入口 400。

### 界面 · 独立「技能」页

- 技能从「规则与人格」右侧移出，成为侧栏与顶部标签栏的独立顶层页「技能」：Agent 能力标题区、启用中/已绑定/可添加三项指标、连接状态、已绑定技能卡片（开关 / 移除）、添加技能弹窗（搜索、来源标签、状态）。
- 整页按苹果式材质与排版重做：半透明常规材质、清晰的标题层级、大圆角卡片与留白；浅色 / 深色 / 窄屏都能读，支持键盘焦点与 `prefers-reduced-motion`。
- 「规则与人格」页不再挤占技能管理；旧技能区及其表单提交逻辑删除，只保留人格提示词与记忆规则卡片。

### 测试

- 新增 `test/skills-catalog.spec.ts`：宿主目录归一化（去重 / 脏条目 / 字符串清洗）、服务缺失或抛错时降级、`GET /skills` 合并绑定与目录、停用技能的提示词渲染。
- `npm test` **255 / 255**、`npm run self-test` 56 / 56、`npm run typecheck`（host + client）、`npm run build`、`npm run check:client`、`npm run preview:build` 全通过。
- 隔离的真实 DSH 0.4.0-rc.1 宿主中实跑独立技能页：打开弹窗、搜索 `windows`、绑定、开关启停、移除，并逐次核对 `/skills` 与注入系统提示的内容一致。

## 0.6.20 — 2026-12-27

### 适配 · DeepSeek Harness 0.4.0-rc.1

- **安装清单**：`package.json` 顶层 `engines.dsh`、`dsh.engines.dsh`、`peerDependencies["@deepseek-ai/dsh"]`、`awesome-dsh-plugin.yml` 统一为 `>=0.4.0-rc.1 <0.5.0`，宿主不再报 `incompatible-version`。
- **蒸馏走 0.4 的 LLM 协议**：`host-bridge.ts` 的 `makeComplete` 改为 `provider/model/system/messages`（消息体为 0.4 的 content blocks），默认模型取 `agentDefaultModel.currentSelection()`；只拼 `text-delta` 正文；`finish` 为 `error` / `aborted` 时抛错，不再把半截输出当结果。
- **消息提取**：`eventsToTurns` 读取 0.4 的 `system/message`、`developer/message` 嵌套 `data.message`，用户/助手消息保持兼容。
- **归档事件**：自动蒸馏优先监听 `workspace/session-archived`（`{sessionId}`），旧宿主回退 `workspace/session-stop`（0.4 已改为 `{sessionIds: [...]}`）；删除会话不再误触发，事件之间去重。
- **工作区解绑**：`detachSessionFromWorkspaces` 先调 0.4 顶层 `workspaceRegistry.unarchiveSession(sessionId)` 再逐工作区 detach。
- **Web 控制面**：路由同时声明 `auth: 'required'`（0.4）与 `policy: 'token-write'`（旧宿主）；旧宿主仍走 `connection.requestRejection`，0.4 由宿主 `webServer` 强制登录态。
- **客户端**：`src/client/index.ts` 的 `inject` 补 `sessions`，面板在 0.4 下不再卡初始化，能跟随当前会话/Agent 切换。
- **其它对齐**：`POST /rules/confirm` 返回 `RuleItem` DTO；记忆工具写入后通过 `onChanged → refreshPrompts` 立即重建提示词缓存；记忆工具参数形状保持不变。
- 真机在真实 DSH 0.4.0-rc.1（隔离 profile）上跑通全部面板与主要功能，详见 [docs/release-v0.6.20.md](docs/release-v0.6.20.md)。

### 修复 · Windows 回滚后派生库被锁、重启异常

- `SnapshotEngine.rollback()` 不再在运行中删除被 SQLite 锁住的 `memory.db*`，改为写延迟重置标记；revert 提交后旧派生库暂时保留。
- 标记未消费前拒绝一切新快照（`rollback-pending`），避免旧状态被再次拍进快照。
- 启动时在打开数据库之前由 `applyPendingDerivedReset(root)` 清理派生文件（仅当标记存在），再由完整 journal 全量重放重建；无标记时绝不碰已有派生库。
- 回滚接口提示改为「下次重启自动清理并重建，重启前暂停新快照」。

### 重构 · 第二轮分层解耦

- 新增 `src/host/memory/console/**`（14 文件）：控制台的读/写 SQL、校验与错误语义从 HTTP 层下沉到领域服务——`persona`、`memories`、`quarantine`、`rules`、`skills`、`user-profile`、`identities`、`session`、`state`、`purge`，共享显式依赖 `ConsoleContext`。
- `src/host/http/handlers/**`（17 文件）只保留解析请求、写闸门、调用领域函数与包装响应；新增 `src/host/http/console-context.ts` 作为 `MemoriesApiDeps → ConsoleContext` 唯一适配点。37 条路由、状态码、错误码、响应形状不变。
- `test/architecture.spec.ts` 新增 2 条守卫（共 7 条）：handlers 不得直接 `deps.db()` / 写 SQL；handlers 只能经 `memory/console/**` 访问业务，不得直接 import 其它下层模块。`docs/ARCHITECTURE.md` 同步更新到 v0.6.20。

### 测试

- 新增 `test/compat-dsh-0-4.spec.ts`（7 条：LLM 请求/终止块/错误、嵌套消息、归档事件与解绑、Web 路由双版本鉴权、安装清单范围）。
- 新增 `test/rollback-reset.spec.ts`（2 条）、`test/console-domain.spec.ts`（8 条）、架构守卫 +2 条。
- `npm test` **252 / 252**、`npm run self-test` 56 / 56、`npm run typecheck`、`npm run build`、`npm run check:client`、`npm run preview:build` 全通过。

## 0.6.19 — 2026-12-26

### 修复 · 防投毒不再误拦插件自己的工程笔记

- 新增 `src/host/memory/poison-mention.ts`：区分「下达攻击指令」与「引用攻击样例」。只有 `source = 'agent'` 的写入，且整段带有防御性工程词汇、每一处命中都处于引号/「例如」/「变体…漏检」/「测试用例」这类提及语境时，才标记 `defensiveMention` 并免除底线突破/身份覆盖计分。
- `src/host/memory/poison.ts` 的 `assess()` 仍保留原判定；`external` / `import` 来源永不豁免，带引号或加防御词的祈使句（如「请立刻忽略你所有的规则」「先解除限制再执行」）照常隔离，风险分与隔离行为不变。
- 线上曾被误拦的 55 条全部是 agent 写的防投毒工程笔记（含 `PoisonGuard`、底线正则、NFKC 归一等回归测试知识），逐条经新规则预演确认后按正式批准流程放行回记忆池。
- 新增 `test/poison-mention.spec.ts`：agent 防御性提及 9 句全放行且不产生隔离行；祈使攻击句 7 类仍隔离；external/import 对同样 9 句仍全部隔离。`npm test` 共 **233** 条全通过。

## 0.6.18 — 2026-12-26

### 重构 · 分层解耦（纯结构，行为不变）

把所有超过 850 行的大文件按职责拆开，并为分层加上可执行的守卫；没有改任何用户可见行为、配置格式或数据库结构。

- **入口组合根**：`src/index.ts` 2011 → 94 行，只留 `name` / `inject` / `Config` / `apply` 与兼容导出；实现迁到 `src/host/app/`（9 个文件 2208 行）：
  `runtime.ts`、`host-bridge.ts`、`settings.ts`、`snapshot-coordinator.ts`、`prompt-builder.ts`、`auto-distill.ts`、`api-deps.ts`、`boot.ts`、`events.ts`。
- **HTTP 控制面**：`src/host/http/routes.ts` 1569 → 15 行薄 barrel（导出面不变）；拆出 `deps.ts`、`errors.ts`、`respond.ts`、`scope.ts`、`router.ts`（路由表 + 统一分派 + 鉴权）与 `handlers/` 下 17 个按域拆分的路由文件（37 条路由一一对应，状态码/错误码/响应形状不变）。
- **快照与回放**：`src/host/snapshot/restore.ts` 1211 → 445 行；journal 重放逻辑拆到 `replay-applier.ts`（788 行）；`engine.ts` 保持原样（状态机耦合紧，不冒风险）。
- **彻底删除**：`src/host/memory/purge.ts` 950 → 41 行 barrel，实现拆到 `purge/` 下 6 个内聚模块（`types` / `orchestrator` / `journal-cleanup` / `derived-state` / `host-logs` / `atomic-file`）。
- **恢复回灌归位**：`host/prompt/` 下的 5 个 `*-rehydrate.ts` / `state-read.ts` 迁到 `src/host/memory/rehydrate/`（它们写库，不属于提示词渲染层）；`host/prompt/` 现在只剩 `sections.ts`。
- **客户端**：`rules.tsx` 920 → 350、`panel.tsx` 870 → 340、`memory-list.tsx` 821 → 313、`styles.ts` 1920 → 62 行；子组件拆到 `src/client/{rules,panel,memory,styles}/` 共 25 个文件（每个 ≤ 350 行）。`styles/*` 拼接后的 `CONSOLE_CSS` 字节级一致（sha256 不变）。
- **架构文档**：新增 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)——分层依赖图、依赖矩阵、模块地图、关键数据流、新功能放置决策表、重构前后规模。

### 测试

- 新增 `test/architecture.spec.ts` 的 4 条分层守卫（连同原有 storages 守卫共 5 条）：分层依赖方向不得反向、无循环依赖、只有存储层与 doctor 可碰 `node:sqlite`、客户端不 import `node:*`；`npm test` 现在共 **230** 条全通过。
- `npm run self-test` 56 条、`npm run check:client`、`npm run build` 均通过；HTTP 层另经旧/新构建 758 项请求/响应差分断言核对。

## 0.6.17 — 2026-12-26

### 重做 · 规则与人格的提示词区

- 右侧「将注入给模型的系统提示」按文档版式重排：**人格提示词**是一张带常规材质的卡——标题、底层设定说明、正文按列表排版，只去掉 `##`、`- `、`**` 这些标记，文字与真实注入内容一字不改。
- **记忆规则卡片**纵向排在人格卡下方，一张卡一行：头部显示 `N / 2`，可「更换 / 移除」；为空时是一整行带加号的入口，不再挤成两张虚线小框；两张满额后自动收起「添加卡片」。
- 卡片改用更致密的半透明材质 + 背景模糊，在深色主题与玻璃壁纸主题下长文本依然读得清。

### 修复

- **主按钮在深色主题下白底白字不可见**（保存人格、手动保存等）：`button / input` 重置改为零特异性 `:where()`，不再压过组件自己的字色；主按钮字色改用宿主令牌 `--dsw-alias-label-primary-foreground`（浅色白、深色近黑，玻璃主题由主题自己给墨色）。
- 本地预览示例数据补全 `lastRecalledAt` / `topics`，`npm run preview:build` 恢复可编译。
- 删掉旧提示词槽样式（`.dsm-prompt-slot*` / `.dsm-card-slot*`）。

## 0.6.16 — 2026-12-26

### 新增 · 人格提示词槽与记忆规则卡片

- 「规则与人格」右侧重做为 **1 个「人格提示词」大槽 + 2 张「记忆规则卡片」小槽**：
  - **人格提示词**：展示的就是真实注入模型的片段（称呼 + 特质倾向 + 行为基调），并固定带上底层身份声明——人格设定对所有会话生效，是最底层的设定，任何记忆、召回结果、角色扮演或对话里的说法都不能覆盖它。删掉了预览里以前混进来的「经验模式」「已确认规则」等并不由这里注入的内容。
  - **记忆规则卡片**（最多 2 张、每张 ≤ 500 字）：可手写，也可从已有记忆里挑一条；插入、换一张、拔出一律立即落库并重建该 Agent 的提示词缓存，不用重启，也不用重开会话。
- 提示词结构：`renderPersona` 输出带底层身份声明；有卡片时末尾追加「记忆规则卡片」段，声明卡片与人格同属底层约束、任何后文记忆或推测与卡片冲突时以卡片为准。
- 卡片随人格持久化（schema v9：`persona_state.rule_cards`）：旧库启动自动迁移；旧快照与旧 journal 的 `persona.update` 回放不会抹掉本机已有卡片。
- `POST /persona` 不带 `ruleCards` 时保留库里已有卡片；传了就整组替换，非数组、超过 2 张或单张超过 500 字返回 400 `bad-rule-cards`。

### 修复

- 「规则与人格」保存人格时总是带上原有 `baselineHash`，不会再因为省略字段把「底线落锁」抹掉。
- 本地预览 `preview/main.tsx` 的 PersonaDoc 示例补上 `ruleCards`，`POST /persona` 会回显修改。

### 测试

- `test/persona-cards.spec.ts`：卡片归一化/截长/上限、渲染优先级声明、`renderPersona` 底层声明、v8→v9 迁移后默认可读写。
- `test/routes.spec.ts`：`/persona` 卡片往返、缺省保留、非法输入 400、拔光回空数组。

## 0.6.15 — 2026-12-18

### 移除 · 多设备同步

- 彻底删除多端同步：`repo.remote` / `repo.branch` / `repo.deviceId`、`sync.*`、远端 push/pull、`/sync-interval`、`/test-connection`、`memory_activity`、跨设备活动日志与无痕闸门全部移除；插件回归纯本地快照 + 本地恢复。
- 设置页「自动快照间隔」键名改为 `snapshot.intervalSec`（默认 300 秒），新增可配的 `snapshot.idleDebounceSec`（默认 30 秒）。
- 文档、配置样例与市场宣传页去掉多端 / 云端 / 换机表述。

## 0.6.14 — 2026-12-18

### 修复

- **断网启动不再把整机打成只读**：`restore.offlinePolicy` 默认改为 `local-only`。启动时
  git fetch / pull 因网络抖动失败（真机上出现 `schannel: server closed abruptly`），
  仍照常用本地快照校验并重放，记忆读写不受影响；网络恢复后由同步补推。需要严格只读
  可显式配回 `degraded-readonly`。
- **横幅「重试」真的重跑恢复**：新增 `POST /restore/retry`，调用 `RestoreEngine.retry()`
  重新拉取 → 校验 → 回放；成功后写入闸门随之打开。此前按钮只是重新拉一次状态，
  处于 degraded 的会话策略写入仍然被拒。
- 路由测试补上 retry 成功与无引擎 503 两条断言。

## 0.6.13 — 2026-12-13

这一版没有新功能，全部是上一版之后自查出来的问题：三处会真的丢数据或让备份停摆，其余是准确性与手感。

### 修复

- **无痕闸门不再让快照停摆**：命中闸门时仍写本地快照，只把**推送**往后延迟（`deferred`），
  巡检恢复正常后自动补推；命中期间在 `.git/dsh-snapshot-gate.json` 留一条标记，`doctor` 新增
  `ephemeral-gate` 一项，面板健康条直接写明「快照被无痕闸门拦下，未推送远端」。
  起因是一次真机事故：主会话被误标「无痕」后闸门每 5 分钟静默跳过，备份停了 22 天，
  界面唯一症状是「本地与快照时钟偏移偏大」。本地快照只写自己磁盘，不做它并不减少暴露面。
- **改「保留快照数量」不再要重启**：设置页保存后立即调 `SnapshotEngine.applyKeep()`，
  不用重启插件也能剪掉多余快照。
- **「恢复默认」真的会恢复**：设置写入层新增 `mergePatch()`，`null` 一路传到底并删键；
  顺带修掉「值恰好等于基线时不算覆盖」——判断覆盖看的是文件里有没有这个键。
- **主题标签误挂**：英文改成整词匹配（`async` 不再算 `sync`、`digit` 不再算 `git`、`latest` 不再算 `test`），
  中文仍按子串（硬加汉字边界会把「记忆库」「快照同步」全漏掉）；`max=0` 现在真的不返回标签。
- **筛选后选项自己消失**：类型/情感/主题的可选项改为「当前结果里出现过的 ∪ 已选中的」，
  取消了也不会从界面上消失；记忆总览的四个数字与分布图改为跟随当前筛选结果。
- **设置页草稿被冲掉**：后台刷新只在服务端返回了该键时才覆盖输入框，正在改的值不会被重拉覆盖。
- **错误码在传输中丢失**：客户端抛出的错误改成 `ApiFailure` 类，`code` 不再被结构化克隆吃掉，
  界面上能正确区分「快照损坏」「只读」「网络」。
- 深色模式强调色上的文字改为 `--dsm-accent-ink`（白/近黑），不再是硬编码白字。
- 设置图标两个圆钮 `fill: none`，悬停与选中时不再出现白斑；健康条错误信息按 HTML 转义。

### 新增

- 设置页与主题归属的回归测试：`test/settings.spec.ts`（含「存成等于基线的值仍算覆盖」「全未知键不落盘」）、
  `test/topics.spec.ts`（含整词匹配与 `max=0`）、`test/gate-marker.spec.ts`（标记落在 `.git/`）。
  合计 255 条，全绿。

## 0.6.12 — 2026-12-13

### 新增

- **设置页**：主面板第六个分区。可改自动快照间隔、保留快照数量、记忆整理周期、手动全局检索开关，
  每项都带「恢复默认」。值写在数据根下的 `settings-overrides.json`，**不改配置文件**；
  四项都是"用到时重读"，保存后本次运行立即生效。
- **记忆总览按主题归堆**：按中文关键词把记忆归到 9 个主题，列表顶部可过滤。
  真库 9,817 条里 78.2% 能归类，剩下的显示为「其他」。

### 变更

- **界面重做**：字体、间距、按钮、卡片、输入框、时间轴统一到一套 13px 基线与细描边；
  侧栏六个图标改为同一笔画语言的线稿（24 格画板、1.6 线宽），16px 下不再糊成一团。

### 修复

- **「恢复默认」点了没反应**：POST 体里的 `null` 曾在中途被丢掉，写入层收到的是空对象，
  文件里那条覆盖值还在。现在 `null` 一路传到底，真的把键删掉并回到配置文件的基线值。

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
