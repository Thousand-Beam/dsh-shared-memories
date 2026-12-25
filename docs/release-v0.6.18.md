# v0.6.18 — 分层解耦

一次纯结构重构：把几个月迭代里长成巨无霸的几个文件按职责拆开，并给分层加上机器守卫。**行为、配置、数据库结构与上一版 0.6.17 完全一致。**

## 改了什么

### 组合根变薄

`src/index.ts` 从 2011 行缩到 **94 行**，只留 `name` / `inject` / `Config` / `apply` 和兼容导出；实现搬到 `src/host/app/`（9 个文件）：

| 文件 | 职责 |
|---|---|
| `runtime.ts` | `Runtime` 类型 + `createRuntime` |
| `host-bridge.ts` | 宿主最小接口、会话读取、工作区摘除 |
| `settings.ts` | 设置基线 / 覆盖层读写 |
| `snapshot-coordinator.ts` | 快照触发、夜间整理节流、定时器 |
| `prompt-builder.ts` | 提示词构建 / 缓存刷新 / 逐轮召回 |
| `auto-distill.ts` | 自动与手动提炼调度 |
| `api-deps.ts` | HTTP 接口依赖装配 |
| `boot.ts` | 启动恢复编排 |
| `events.ts` | 宿主事件、Prompt 段、工具、信号注册与清理 |

### HTTP 层按域拆分

`src/host/http/routes.ts` 从 1569 行缩到 15 行 barrel（导出面不变），实现拆到 22 个文件：`deps / errors / respond / scope / router` + `handlers/` 下 17 个按域拆分的路由模块，37 条路由一一对应；鉴权、状态码、错误码与响应 JSON 形状都保持原样。

### 其余拆分

- `snapshot/restore.ts` 1211 → 445 行，journal 重放部分拆到新文件 `replay-applier.ts`（788 行）；`engine.ts` 不动。
- `memory/purge.ts` 950 → 41 行 barrel，实现拆到 `memory/purge/` 下 6 个模块。
- `host/prompt/` 下做写库回灌的 5 个文件迁到 `host/memory/rehydrate/`（归位到 memory 层）；`host/prompt/` 现在只剩 `sections.ts`。
- 客户端四个大文件拆开：`rules.tsx` 920 → 350、`panel.tsx` 870 → 340、`memory-list.tsx` 821 → 313、`styles.ts` 1920 → 62；子组件分到 `client/{rules,panel,memory,styles}/` 共 25 个文件（每个 ≤ 350 行）。样式拼接后的 `CONSOLE_CSS` 与拆分前字节级一致。

### 架构文档与守卫

- 新增 [docs/ARCHITECTURE.md](ARCHITECTURE.md)：分层依赖图、依赖矩阵、每个模块的职责、关键数据流（启动 / 快照 / 恢复回放 / 提示词 / HTTP / 客户端）、新功能该放哪的决策表、重构前后规模对照。
- `test/architecture.spec.ts` 新增 4 条守卫（连同原有 storages 守卫共 5 条）：低层不得反向依赖高层、禁止循环依赖、只有存储层（与 doctor）可直接访问 `node:sqlite`、客户端不得 import `node:*`。以后谁再把分层搅乱，`npm test` 直接红。
- README 的测试数字与文档链接同步更新。

## 升级

- 更新到 0.6.18 后重启 DSH 即可；不需要动 `memory.db`，不需要改配置。
