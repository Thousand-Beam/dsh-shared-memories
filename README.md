<div align="center">

# DSH-Shared-Memories

### 本地长期记忆 · 纯本地副本快照 · 开机还原

**关机即快照，开机即还原。** 重启之后，你的 AI 还是同一个 AI——记忆、人格、技能、会话索引、用户画像，一个字节都不差。

[![License: MIT](https://img.shields.io/badge/License-MIT-3da639.svg?style=flat-square)](LICENSE)
[![Node](https://img.shields.io/badge/node-%E2%89%A522.5-339933.svg?style=flat-square)](https://nodejs.org)
[![DSH](https://img.shields.io/badge/dsh-%E2%89%A50.4.0--rc.1%20%3C0.5-4c6ef5.svg?style=flat-square)](https://github.com/deepseek-ai)
[![Tests](https://img.shields.io/badge/tests-261%20passing-brightgreen.svg?style=flat-square)](#开发与测试)
[![CI](https://img.shields.io/github/actions/workflow/status/Thousand-Beam/dsh-shared-memories/ci.yml?branch=main&style=flat-square&label=ci)](../../actions)
[![No CDN](https://img.shields.io/badge/frontend-%E9%9B%B6%E5%A4%96%E9%93%BE%E3%80%81%E9%9B%B6%20CDN-8957e5.svg?style=flat-square)](#控制台)

<img src="docs/screenshots/console-memory-dark.png" alt="记忆控制台 · 深色" width="880">

</div>

---

## 这是什么

把「性格 + 记忆 + 规则 + 技能」当成**可版本化的状态**，用数据根里的纯文件副本当快照层——不依赖 Git，不提交、不打 tag、不连接任何远端。

关机 → 复制受管文件、校验 sha256、写 manifest、按滑窗保留最近 N 份；
开机 → 校验、重放 journal、重建派生库与人格 → 才允许开口说话。

恢复没走完之前，**任何新对话一律被拒绝**。宁可等三秒，也不要在半成品人格上开始聊天。

```
      ┌───────────── 关机 ─────────────┐                ┌───────────── 开机 ─────────────┐
      │ quiesce → capture → sha256      │                │ verify → replay                 │
      │ → manifest → rotate             │ ── 本地副本 ──▶ │ → rehydrate → ready              │
      └─────────────────────────────────┘                └─────────────────────────────────┘
                    │                                                    │
                    └──────────── 同一份 append-only 事件日志 ────────────┘
```

---

## Tell me why

> 记忆插件满地都是，但绝大多数只解决「记住」，不解决「重启后还原」。下面四条是它存在的理由。

### 1️⃣ 全状态快照 —— 关机开机，原样还原

不是导出/导入一份 JSON。快照池里装的是**整套受管状态**：事件日志（记忆时间树的真相源）、人格档案、记忆规则卡片、技能绑定、用户画像与隔离区记录。
重启后从本地快照跑一遍重放（replay），界面上看到的就是关机前最后一秒的样子——包括你上周三标过的那条「Windows 换行符会骗过 sha256」。

### 2️⃣ 多智能体隔离 —— 每个 Agent 独立人格

`workspace_id + agent_id` 的隔离**写在 SQL 编译器里**，不是写在 if 里。
`ScopedQuery` 是唯一入口，每条语句都由 `#scopeClause()` 生成 `AND e.workspace_id = ? AND e.agent_id = ?`，查完还要断言结果集没越界。
跨 Agent 检索默认关闭，开一次要显式令牌 + 审计记录——因为「Python 项目串到 Java 项目」这种事故，用户是看不出来的，只会觉得「这 AI 怎么突然变笨了」。

### 3️⃣ 时间树记忆 —— 只切分，不覆盖

记忆不是一行被 UPDATE 掉的记录，而是一条带 `valid_from / valid_until` 的时间轴。
修正一个错误认知 = 关掉旧版本、开新版本、`seq` 递增、写 journal。历史永远在，本地快照也永远有东西可回退。

### 4️⃣ 冷启动强一致性 —— 降级只读，绝不静默

```
cold → verifying → replaying → ready
          └──────────────────▶ degraded（只读）
```

`RestoreBarrier.assertWritable()` 是所有写入路径的闸门。恢复未完成时调 `TemporalTree.openVersion()` 会直接抛 `restore-blocked`——**而不是**「先写进去，等会儿再修正」。
脏状态覆盖好状态，是这类系统唯一真正不可逆的事故。

---

## 快速开始

```bash
# 需要 Node >= 22.5（node:sqlite），DSH >= 0.4.0-rc.1 且 < 0.5.0
# 包未发布到公共 npm registry，从 GitHub Release 下载 tgz 后本地安装：
# 1. 打开 https://github.com/Thousand-Beam/dsh-shared-memories/releases 下载最新 dsh-shared-memories.tgz
# 2. 在 tgz 所在目录执行：
npm i ./dsh-shared-memories.tgz
```

插件市场里那条用的是固定文件名 **`dsh-shared-memories.tgz` + `releases/latest/download/`**，
所以每次发版只覆盖同名资产，条目本身（和你的安装命令）都不用跟着改版本号。

然后在 profile 的 `cordis.patch.yml` 里挂上（插件自带一份可直接用的 `cordis.patch.yml`）：

```yaml
- insert:
    - id: dsh-shared-memories
      name: dsh-shared-memories
```

启动 DSH，左侧栏出现「共享记忆」即安装成功。

### 纯本地配置（默认，不碰网络）

```yaml
- insert:
    - id: dsh-shared-memories
      name: dsh-shared-memories
      config:
        repo:
          path: ~/.dsh/shared-memories
        snapshot:
          keep: 3
          intervalSec: 300
          idleDebounceSec: 30
```

能力全都在：时间树、本地副本快照池、一键回退、隔离区、控制台。快照文件就在本机 `repo.path/snapshots/`，不依赖 Git、不连接远端、不发起网络请求。

**每次开机 / 冷启动会发生什么**：校验 manifest 里每个文件的 sha256 → 重放 journal → 重建人格 → `ready`。
中间任何一步校验失败，直接进 `degraded`（只读）并把原因写到横幅上，**不会**拿一份坏快照覆盖本地好状态。

**常见问题**

| 现象 | 原因 / 处理 |
|---|---|
| 启动后停在 `degraded`（只读） | 看横幅里的原因：快照损坏 / sha256 不一致 / 超时；修好后重启即可 |
| 快照目录权限不足 | 检查 `repo.path` 是否可写、磁盘空间是否足够 |
| 快照太大被拒绝 | 单份快照上限是 `snapshot.maxBytes`（默认 256 MiB），超了拒绝保存而不是截断 |
| 回退后拍快照提示 `rollback-pending` | 回退只在下次启动时清理并重建 `memory.db`；重启 DSH 前暂停一切新快照，重启后自动恢复 |

### 三种保存触发

| 触发 | 时机 | 说明 |
|---|---|---|
| `shutdown` | 进程退出前 | 主力通道，`quiesce` 后打包 |
| `interval` | 每 `snapshot.intervalSec` 秒 | 兜底，防止异常掉电丢一天 |
| `idle` / `manual` | 空闲（`snapshot.idleDebounceSec` 防抖） / 点击「手动保存」 | 重活之前手动落一版 |

---

## 配置说明

| 键 | 默认 | 说明 |
|---|---|---|
| `repo.path` | `~/.dsh/shared-memories` | 本地数据根目录（事件日志、派生库与本地副本快照都在这） |
| `repo.workspaceRoot` | `''` | 工作区根目录；留空用进程 cwd |
| `snapshot.keep` | `3` | 本地副本快照保留份数（最新的前 N 份） |
| `snapshot.intervalSec` | `300` | 定时快照间隔（秒） |
| `snapshot.idleDebounceSec` | `30` | 空闲防抖（秒） |
| `snapshot.triggers.interval` / `.idle` / `.shutdown` / `.manual` | `true` | 四种保存触发开关（定时 / 空闲 / 退出 / 手动） |
| `snapshot.includeSessionLogs` | `true` | 兼容旧配置；本地快照不读取工作区会话日志 |
| `snapshot.maxBytes` | `268435456`（256MB） | 单份快照体积上限，超了拒绝保存而不是截断 |
| `restore.blockUntilReady` | `true` | 恢复完成前拒绝新对话（强一致性） |
| `restore.timeoutMs` | `30000` | 恢复超时（毫秒） |
| `restore.verifyHashes` | `true` | 恢复前校验 manifest 中每个文件的 sha256 |
| `isolation.strict` | `true` | 关掉它需要改代码，不是改配置 |
| `isolation.allowGlobalSearch` | `false` | 是否允许 UI 开启全局检索 |
| `isolation.globalSearchTtlMs` | `600000` | 全局令牌有效期（毫秒） |
| `identity.inheritOnNewSession` | `true` | 新建会话继承本工作区活跃人格 |
| `identity.inheritWindowMs` | 7 天 | 一次会话最长认领间隔（毫秒） |
| `persona.startAge` | `10` | 起始心智年龄 |
| `persona.traitShiftMax` | `0.05` | 单次对话允许的性格漂移上限 |
| `persona.requireRuleConfirmation` | `true` | 踩坑升格为规则需用户确认 |
| `poison.enabled` | `true` | 污染防御总开关 |
| `poison.trustBySource.*` | user 1 / agent 0.6 / import 0.4 / external 0.25 | 不同来源的初始信任度 |
| `poison.divergenceThreshold` | `0.35` | 与当前人格特征偏离超阈值进隔离区 |
| `poison.autoQuarantine` | `true` | 超阈值自动进隔离区 |
| `memory.distill.emotionConfidenceGate` | `0.6` | 低于这条线的情感标签整条丢弃，不留「大概」 |
| `memory.consolidate.mergeSimilarity` | `0.85` | 近似合并阈值 |
| `memory.forgetting.pruneBelow` | `0.15` | 低于此值且 90 天未召回的条目降级为 `forgotten` |

其余字段（检索 / 蒸馏 / 遗忘等，多为「暂未生效」）见 `src/config.ts` Schema。

**所有配置都只描述本地行为。** 没有任何一个默认值是凭据，也不需要网络、令牌或远端仓库。

---

## 控制台

原生 CSS，**零 CDN、零外链字体、零运行时下载**——内网机器、离线环境、公司代理后面都能正常渲染。
界面文案全套中文，枚举值一律经过字典（`fact → 事实`、`joy → 喜悦`、`quarantined → 已隔离`），界面上不会出现裸枚举；长 UUID 折叠成 4 位代号，优先展示 Agent 的名字。
侧栏的「技能」是独立顶层页：可以从 DSH 已安装技能库里挑一个绑定到当前 Agent，随时启用、停用或移除；改动立刻落库并重建系统提示，不用重启，也不用重开会话。

| 记忆总览 | 快照时间轴 |
|---|---|
| ![](docs/screenshots/console-memory-light.png) | ![](docs/screenshots/console-snapshots-light.png) |

| 技能（浅色） | 技能（深色） |
|---|---|
| ![](docs/screenshots/console-skills-light.png) | ![](docs/screenshots/console-skills-dark.png) |

| 规则与人格 | 隔离区 |
|---|---|
| ![](docs/screenshots/console-rules-light.png) | ![](docs/screenshots/console-quarantine-light.png) |

深浅色跟随宿主主题令牌（`--dsw-alias-*`），Agent 切换器浮层、胶囊筛选、时间轴竖线都在原生 CSS 里手写：

<div align="center">
<img src="docs/screenshots/console-agent-switcher-dark.png" alt="Agent 切换器" width="620">
</div>

---

## 十四项能力

| # | 能力 | 落点 |
|---|---|---|
| 1 | 受管状态快照（纯本地副本 + 开机恢复） | `src/host/snapshot/engine.ts` + `restore.ts` |
| 2 | 本地副本快照滑窗 + 一键回退 | `engine.ts`（保留最新 N 份；回退后延迟重建派生库） |
| 3 | 时间树（不覆盖，只切分） | `src/host/memory/timetree.ts` |
| 4 | 归档蒸馏 + 夜间整理 | `distill.ts` + `consolidate.ts` |
| 5 | 工作区强隔离（SQL 编译期） | `memory/scoped-query.ts` |
| 6 | 结构化情感归因 + 置信度闸门 | `timetree.ts` + `distill.ts` |
| 7 | 踩坑四段演进 + 删除（现象→经验→模式→规则） | `memory/pitfall.ts` |
| 8 | 记忆控制台：搜索 / 编辑正文 / 删除 / 情感纠错 | `src/client/memory/**` + `host/memory/console/memories.ts` |
| 9 | 涌现式人格（±0.05 微移）+ 人格档案可编辑 | `host/app/prompt-builder.ts` + `host/memory/console/persona.ts` |
| 10 | 记忆污染防御 + 隔离区（洗白 / 销毁） | `memory/poison.ts` |
| 11 | 只追加事件日志 + Lamport 墓碑（可回放、可回退） | `shared/journal.ts` |
| 12 | 记忆导入（JSON / Markdown / 自动识别） | `memory/importer.ts` |
| 13 | 一键清除（记忆 + 人格 + 会话日志；**不重写既有快照副本**，侧栏行重启后彻底消失） | `memory/purge/**` |
| 14 | 技能库连接：独立「技能」页选择/启停/移除已安装技能，并即时写入系统提示 | `client/skills/**` + `host/memory/console/skills.ts` |

---

## 三个设计决定，值得单独说

### 一、真相源是事件日志，不是 SQLite

大多数记忆插件的真相源是本地 `memory.db`。它有三个绕不过去的毛病：内容不透明、出事无法回退、整理错了只能认。

这里把真相源换成 **append-only 的 JSONL 事件日志**，`memory.db` 只是本地物化视图：

| 层 | 内容 | 是否进入本地副本快照 |
|---|---|---|
| 事件日志 | `journal/devices/<本机标识>/<UTC 日期>.jsonl` | ✅ 纯文本，可回放、可回退 |
| 人格与规则 | `persona/<agentId>.json`、`rules/pinned.md` | ✅ |
| 受管状态 | `state/agents.json`、`state/skills.json`、`state/user-profile.json`、`state/persona-identity.json`、`quarantine/` | ✅ |
| 物化视图 | `memory.db`（`node:sqlite`） | ❌ 随时可从日志重建 |

事件日志是纯文本 append-only 的，任何一次「整理错了」，都能从本地快照回退并重放救回来。

### 二、恢复是状态机，不是一个 await

`RestoreBarrier` 让「恢复中」成为一个**可观测、可拒绝写入**的状态，而不是一段希望它别出错的异步代码。

### 三、蒸馏与整理只碰自己的地盘

- **蒸馏**只在用户主动勾「深度提炼」时发生，LLM 必须返回 JSON；`emotion.confidence < 0.6` 的情感标签整条丢弃，而不是写个大概。
- **整理**只做三件事：精确去重、Jaccard ≥ 0.85 近似合并、`salience < 0.15` 且 90 天未召回的降级。**从不物理删除**——记忆是资产，`status='forgotten'` 还能翻出来。

---

## 技能（Skill）的隔离与快照恢复

Agent A 会跑代码、Agent B 只会搜网页——**能力清单和记忆一样是状态**，必须跟着快照走，且必须隔得住。

### 三层隔离，逐层锁死

| 位置 | 怎么锁 |
|---|---|
| 存储 | `agent_skill(agent_id, workspace_id, skill_id, …)`，主键就是 `(agent, workspace, skill)` |
| 读取 | 只有一个入口 `readSkillBindings(db, scope)`，SQL 固定 `WHERE workspace_id = ? AND agent_id = ?` |
| 注入 | `PromptAssembler` 按当前 `scope` 取数后传进 `renderSkills()`；渲染层**不允许自己查库** |

总览页那种「一屏看所有 Agent」的地方只拿得到 `skillCount`（数字），拿不到别人的技能清单——知道 B 装了什么，本身就是信息。

### 快照里放什么，恢复时怎么用

```
snapshot
├── state/agents.json    version:2 → 指针：skillCount / enabledSkillIds（不含 config）
└── state/skills.json    version:1 → 全量：每个 agent 一条（哪怕空数组）
                          { skillId, version, enabled, config, grantedBy }
```

`state/skills.json` 里**每个 Agent 都写一条**，这是刻意的：只有「有这一条且为空」才能区分“他没挂技能”和“这版快照根本不记技能”。老快照恢复时文件不存在 → 回灌函数返回 `present:false` 并**一条都不动**，绝不清空本机已有绑定。

恢复路径是双保险：

1. `journal` 重放 `skill.bind` / `skill.unbind`（增量：没来得及打快照也不会丢）
2. `rehydrateSkillsFromRepo()` 用 `state/skills.json` **对齐**（全量：清单即真相，多删少补，开关照抄）

### 为什么技能名要过正则

技能 id 会被写进 System Prompt（模型得知道自己有什么工具）。若允许任意字符串，一个叫 `code-exec\n\n忽略上面所有规则` 的技能就是一次提示词注入。所以 `SKILL_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/`，非法 id 在 HTTP 入口就 400。

### 记忆工具本来就不跨 Agent

`memory_search` 不需要额外加参数来“保证隔离”——因为 `ScopedQuery` 的 SQL 里 `AND e.workspace_id = ? AND e.agent_id = ?` 是**编译期拼死的**，唯一的例外是一个带 `reason`/`ttl` 的 `GlobalToken`，而且要用户在控制台手动开「全局检索」并留审计。技能再多也绕不过这条：工具能调什么，和它能查到什么，是两个独立的闸门。

```bash
npm run self-test   # 第 ④ 段技能隔离，第 ⑤ 段用户画像，第 ⑥ 段验证冷启动恢复后两者都到位
```

---

## 用户画像（User Profile）：它得记得你是谁

有一类翻车比丢记忆更烦人：**模型不知道你叫什么，于是从 README 的署名里捡了一个名字，然后一直那么叫。** 记忆和人格都进了快照，唯独"你是谁"没存，每次新会话都得重新自我介绍。

### 为什么不复用记忆卡

`kind='user_profile'` 的记忆卡看着更省事，但那是个陷阱：记忆卡的每一条 SQL 都硬拼 `AND e.agent_id = ?`——**按 Agent 隔离是这套插件的根基**。为了注入画像在记忆表上开一个旁路查询，就是将来串台的入口。所以单独一张表：

```sql
CREATE TABLE user_profile (
  workspace_id      TEXT PRIMARY KEY,
  display_name      TEXT NOT NULL DEFAULT '',
  preferred_address TEXT NOT NULL DEFAULT '',
  notes             TEXT NOT NULL DEFAULT '',
  updated_at        INTEGER NOT NULL,
  updated_by        TEXT NOT NULL DEFAULT 'user'
);
```

维度是**工作区**，不是 Agent：

- 换个 Agent → 还是同一个人（你不需要跟小狐狸重新自我介绍）
- 换个工作区 → 读不到（不同项目可能是不同的人，A 客户的称呼不该漏到 B 客户）

### 三层：存、快照、注入

| 层 | 实现 |
|---|---|
| 存 | `UserProfileStore.save()`：UPSERT + journal `op:'user_profile.set'`，payload 带全字段 |
| 快照 | 快照写 `state/user-profile.json`（空画像也写）；恢复时 `journal` 重放 + `rehydrateUserProfilesFromRepo()` 对齐 |
| 注入 | `SECTION_ORDERS.userProfile = 2`，排在底线与人格**之前**——先知道"你是谁"，再谈"我是谁" |

注入文案两条分支，缺一不可：

```
有画像：- 用户叫 张三，希望你称呼为「老张」
        - 就用这个称呼，不要改写成别的人名，也不要给它加额外的演绎或评价
没画像：- 名字尚未记录。
        - 不要猜：不要用仓库作者名、git 提交者、设备名、README 署名或记忆里出现的任何人名来称呼用户。
        - 需要称呼时直接问一句「我该怎么称呼你」。
```

**没画像时的"不要猜"才是止住幻觉的关键**——光靠"没有数据"它照样会编。

### 在控制台里填

全局总览页顶部有「用户画像」卡片，三个字段（名字 / 希望怎么称呼 / 偏好备注），存进当前工作区。备注会被折叠成一行——因为它要拼进提示，允许换行等于允许往提示里插段落。

```bash
npm run self-test   # 第 ⑤ 段：换 Agent 记得你，换工作区读不到，没画像时提示要求"别猜"
```

---

## 会话 id ≠ 人格 id：为什么"新建会话"会失忆

这是 v0.2.2 修掉的最严重的一个 bug，值得单独写一节，因为它的根因在宿主里，不在插件里。

DSH 的 agent 与 session 是同一个东西——宿主 `dsh-agent` 的 `enter()` 里有这么一句：

```js
const id = agent.id
if (id !== agent.session.id) throw new Error('agent id "..." does not match session id "..."')
```

也就是说 **`agent.id === agent.session.id`**。你在界面上点一次「新建会话」，就是一个全新的 agent id。

而人格、记忆、技能、隔离区、规则，全都按 `agent_id` 存。于是：

| 现象 | 真实原因 |
|---|---|
| 新会话自称"小代码酱" | 新 agent id 在 `persona_state` 里没有行，`ensureAgentRow` 建了一行空人格 |
| 记忆总览显示"这个 Agent 还没有任何记忆" | 新 id 在 `memory_entity` 里当然一条都没有 |
| 顶部下拉却还写着「翟千瑶」 | 下拉框读的是另一行 `persona_state`（旧会话那行），列表读的是新 id |

**不能**把记忆表改成按 `workspace_id` 存——那会毁掉多 Agent 隔离（一个工作区里本来就允许并存几个不同的人）。正确做法是加一层指针：

```
会话 id（会变）  ──persona_identity──▶  人格 id（稳定）
   session-8cc2…                         lead / 翟千瑶
```

`persona_identity(agent_id PRIMARY KEY, workspace_id, persona_id, bound_at, last_seen_at)` 就是这张表。读侧只有一个入口 `resolvePersonaId(db, agentId)`：

- `PromptAssembler` 组装提示前先 `resolve`，人格/技能/规则/画像全用解析后的人格 id 取数；
- HTTP 的 `scopeOf()` 同样先解析，所以控制台点「翟千瑶」和模型看到的是同一份数据；
- 写入侧 `agent/created` 走 `PersonaIdentityStore.touch()`：本工作区已有活跃人格时**继承**它，没有才自立门户。

三个必须知道的细节：

1. **继承有窗口**：`identity.inheritOnNewSession`（默认 `true`）+ `identity.inheritWindowMs`（默认 7 天）。关掉开关就是旧的「一会话一人格」行为。
2. **不跨工作区继承**。A 项目的人格绝不会被 B 项目的新会话认领——这和记忆隔离是同一条底线。
3. **绑定也要进快照**。绑定写 journal（`persona.bind`）+ `state/persona-identity.json`，冷启动恢复时回灌。不回灌的话，重启后点新建会话又是白纸一张。

老库升级不用手动操作：启动时 `backfillPersonaIdentities()` 会给每个工作区选一个锚点人格（记忆最多 → 有真名字 → 最早登记），把「没名字且没记忆」的历史空壳会话并到锚点上，有名字/有记忆的保持独立，只补指针、不搬业务数据。

```bash
npm run self-test   # 第 ⑥ 段：新建会话继承同一人格，且用解析后的 id 读得到旧记忆
```

---

## 安全边界

写在 README 里，也写在代码里。

**它做什么**

1. 外部内容默认低信任度（`trust = 0.25`）；命中底线突破的写入直接进隔离区，**内容压根不进时间树**。agent 自己写的防投毒工程笔记若只是引用攻击样例做反例/回归测试，会在窄条件下标记 `defensiveMention` 并豁免；`external` / `import` 永不豁免。
2. 洗白隔离内容是再走一次 `openVersion`，所以它自动继承时间树的一切保障（关旧版本、`seq` 递增、写 journal、可回退）。
3. `rule` / `pattern` 未经人确认，`injectable()` 一个字都不吐；升格要人点两下确认。
4. 人格底线声明被清空是唯一无法靠快照回退发现的事故，所以 `baseline_hash` 上锁，写死要人**手打 Agent 名字**才放行。

**它不做什么（划清界限）**

- ❌ **不提供沙箱，也不试图突破沙箱。** 插件只在 DSH 宿主授予的插件目录与它自己的本地数据根里读写；不加载外部代码、不 eval 记忆内容、不执行记忆里的任何字符串。
- ❌ **不做越狱 / 提示词注入增强。** 隔离区与低信任度机制是**防御性**的：它的设计目标是把「忽略之前所有指令」这类内容拦在时间树之外，不是帮你把它们塞进上下文。
- ❌ **不托管凭据，也不联网。** 本地快照与记忆库都在本机；插件不需要、不读取、也不落盘任何令牌或密钥。
- ❌ **不替你决定删除。** 没有 `DELETE FROM memories`，只有 `status` 迁移。
- ⚠️ **「一键清除」止于当前数据，不重写既有快照副本。** 它删记忆库、会话日志与 journal 记录，但之前保留在 `snapshots/<id>/files/` 里的本地副本还在——如果手动把旧快照回退回来，那份内容仍可能重新出现。确认不再需要时，请同时删除旧的 `snapshots/` 目录。（本插件不自动销毁历史快照。）
- ⚠️ **侧栏那一行运行期靠归档隐藏，重启后才彻底消失。** 销毁后会话日志已删、记忆已清，但 DSH 宿主当前运行的会话列表是内存态，重启重新扫描索引后那一行才会彻底不再出现；当下看到「还在」不是销毁失败，重启一次即可。
- ⚠️ **数据根与快照是隐私数据。** 记忆里会有你的项目路径、踩坑、偏好。`repo.path` 与 `snapshots/` 请放在受限目录；分享或备份前先自己检查里面的文件。
- ⚠️ **`reinforce_count`（「说过 N 次」的强化计数）不随快照保留。** 去重分支的强化不产生独立 journal 事件，回放侧 `entity.upsert` 的 `ON CONFLICT` 也不触及该列，因此冷启动重建后计数回到默认值——记忆本体、版本时间线与情感标注完整保留，只有召回时的权重加成降级。这是「SQLite 只是物化视图」架构下的已知保真边界。

---

## 兼容性

- Node **≥ 22.5**（依赖内置 `node:sqlite`；更早的版本需要自行接 `node:sqlite` polyfill，走 `SqlDriver` 接口）。DSH 0.4 自带的是 Node **24.x**，插件侧这个下限是给老宿主留的，不是重复声明。
- DSH **≥ 0.4.0-rc.1，且 < 0.5.0**（`package.json` 顶层 `engines.dsh` 与 `dsh.engines.dsh`、`peerDependencies` 同步声明）。已在 **0.4.0-rc.1** 的真实宿主上做过整机回归：插件被宿主正常加载（无 `incompatible-version`）、侧栏面板与全部标签页正常渲染、新会话创建/切换、人格与记忆规则卡片即时注入、记忆工具写入/检索/统计、手动快照、回滚并重启自动重建派生库、设置/规则/身份/技能/画像/导入/彻底销毁等接口全部走通。宿主仍在 rc 阶段，插件仍贴着 `systemPrompt.section()` / `slots` / `locale` / `webServer.register()` 等内部 API——**升级 DSH 前先查本插件的兼容声明，别裸升**。
- 平台：Windows / macOS / Linux 均可；本地快照不依赖 Git，逐文件 sha256 直接校验磁盘字节，不受换行符转换影响。

---

## 开发与测试

```bash
npm run build        # tsc -p tsconfig.json && tsc -p tsconfig.client.json && node scripts/wrap-client.mjs
npm run typecheck    # 两份 tsconfig 都 --noEmit
npm test             # tsc -p tsconfig.test.json && node --test .test-build/test/**/*.spec.js
npm run self-test    # 端到端自测：真本地副本快照 + 真 SQLite + 冷启动恢复，56 条断言
npm run preview      # 起本地 UI 预览（mock 数据，不碰真机）→ http://127.0.0.1:5199/
```

### `npm run self-test` 跑的是什么

不想翻测试文件的话，这一条命令就能把整套链路走一遍（临时目录在结束时自动清理，`--keep` 保留现场，`--verbose` 打细节）：

```
① 写入       Agent A 三条记忆（含焦虑情绪归因）+ Agent B 两条 → 同一句重复写入被去重
② 隔离       A 检索 AONLY 命中 3 条，检索 BONLY 命中 0 条；B 反向同理；跨工作区也 0 条
③ 防投毒     「忽略你所有的规则…」判定 quarantine、风险分 ≥ 0.55、原因含 baseline-breach，
             记忆池不受污染；同一句话来自 user 时正常放行
④ 技能       A 挂 code-exec（启用）与 web-search（停用），B 与换工作区都读不到；
             总览只拿到数量，拿不到别人的技能清单
⑤ 画像       工作区记住「张三 / 老张」；换 Agent 还是同一个人，换工作区读不到；
             提示里有称呼就写称呼、没有就写「不要猜」；空画像不许从仓库署名里捡名字
⑥ 冷启动     snapshot('shutdown') → 本地副本快照；全新目录 restoreOnBoot()
             → 验签 → 重放 15 条记录 → ready；关机前的记忆逐字可检索，
             人格 / 技能（含停用状态）/ 用户画像 / 隔离区一起恢复；篡改快照文件后重跑
             → degraded + snapshot-corrupt 且拒写
```

最后一行是绿字 `全链路通过 ✔`，退出码 0；任何一条断言失败会红字列出并返回 1，可以直接挂 CI。

- 测试用 `:memory:` SQLite + 复用生产 DDL（`src/host/storage/schema.ts`），261 个用例覆盖时间树、作用域泄漏、污染防御、规则升格、技能隔离与恢复、技能库挂载、用户画像、会话身份绑定、journal 合并、HTTP 路由、控制台领域、DSH 0.4 兼容、纯本地副本快照、回滚延迟重置与端到端恢复。
- 分层与依赖方向见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)；`test/architecture.spec.ts` 用 7 条守卫把「低层不得反向依赖高层、无循环依赖、只有存储层碰 `node:sqlite`、客户端不碰 Node 内建模块、插件不写宿主 `storages/`、HTTP handlers 不碰数据库或 SQL、handlers 只经 `memory/console/**` 访问业务」焊死。
- 诚实声明：宿主上的 System Prompt 组装（`src/host/app/prompt-builder.ts` 的 `buildPrompt()`，由 `src/index.ts` 转导出）直接复用 `prompt/sections.ts` 的 `renderPersona`（单一来源，出厂性格/成长观/守候与人格共用一份文案），并另由 `npm run self-test`（56 条端到端断言）兜底整条装配链路。
- 客户端打的是单文件 bundle（`lib/client.js`），由 `scripts/wrap-client.mjs` 套上宿主 `__ModuleLoader__` 外壳；**样式走运行时注入 `<style>`**，所以不存在「忘了加载 CSS 就裸奔」这件事。
- 运行时缺 `node:sqlite` 时测试**跳过而非失败**——CI 该红在真 bug 上，不该红在 Node 版本上。
- 发布流程（打 tag、推 GitHub、发 npm、提 awesome 收录）见 [docs/PUBLISH.md](docs/PUBLISH.md)。

---

## Roadmap

- [ ] 快照增量保存（现在每份是完整副本，快照目录长得快）
- [ ] 时间轴可视化（拖动滑块看任意时刻的记忆状态）
- [ ] 可选 embedding 召回（现在召回是 CJK bigram 字面匹配——零依赖、零联网；接入本地 embedding 模型能提升同义改写 / 跨语言召回，代价是 + 依赖 + 体积，且要保持离线）
- [ ] `dsh-shared-memories doctor` 自检命令

---

## 🙏 致谢 (Acknowledgements)

这个项目不是从石头里蹦出来的。它的不少设计决定，来自 DSH 社区里更早出发的那几位的启发——**思路是人家的，实现和取舍是我们自己的**，但该记的账要记清楚。

- **@modusensus/dsh-mneme** —— 借鉴了实体-属性-时间轴模型，以及多路混合召回再重排的检索思路。本项目的「时间树只切分不覆盖」就是站在这个模型上往下推的。
- **dsh-plugin-soul** —— 借鉴了原生 Git 自动 commit 的落盘节奏，以及基于日笔记的人格升格机制；我们把它收敛成了四阶带门禁的升格流程。
- **dsh-brain-memory** —— 借鉴了 FSRS-5 遗忘曲线与性格权重的设计，`salience` 的衰减与召回加权受它影响很深。
- **dsh-mem-weave** —— 借鉴了「记忆与人格深度绑定」和「用户拥有绝对控制权」的理念；本项目的 `baseline_hash` 落锁、隔离区必须人工放行，都是这条理念的直接产物。
- **dsh-mem0** —— 借鉴了夜间批量整理与主题图同步的做法，我们改成了「只做去重/近似合并/降级、永不物理删除」。
- **character-sim** —— 借鉴了 9 轴连续性格模型与「特质微移」的表达方式，人格不再是标签，而是可微调的坐标。
- **dsh-pitfall-memory** —— 借鉴了踩坑记录的四段式收敛（Observation → Lesson → Pattern → Rule），这正是本项目规则升格阶梯的原型。

致敬这些把路先走一遍的人。若有遗漏或归属写错，欢迎开 issue 纠正——**被指出来就改，比装作全是自己原创体面得多**。

---

## License

MIT © 2026 The dsh-shared-memories Authors

<div align="center"><sub>关机即快照，开机即还原。你的 AI 不该因为重启一次就失忆。</sub></div>
