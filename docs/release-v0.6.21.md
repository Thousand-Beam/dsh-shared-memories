# v0.6.21 — 独立技能页 · 技能库连接

技能管理从「规则与人格」里独立出来，成为顶层「技能」页；同时接上 DSH 已安装技能库，能把真正可用的技能挑出来绑定给当前 Agent，并即时注入系统提示。

![技能页（浅色）](https://raw.githubusercontent.com/Thousand-Beam/dsh-shared-memories/v0.6.21/docs/screenshots/console-skills-light.png)

![技能页（深色）](https://raw.githubusercontent.com/Thousand-Beam/dsh-shared-memories/v0.6.21/docs/screenshots/console-skills-dark.png)

## 技能库连接

- **从 DSH 已安装技能库里挑**：读取宿主 `skills.list(agentId)` 的目录，自动归一化（只收合法 id、去重、清洗描述与来源）；宿主没有该服务或 provider 抛错时降级为 `available:false`，页面提示「技能库不可用」而不是整页失败。
- **真绑定**：`bind` / `toggle` / `unbind` 继续写事件日志与 `agent_skill`，并重新读取目录刷新页面；非法 action、脏 agentId、未知技能仍在入口明确报错。
- **停用仍告知模型**：停用不会把技能从提示词里假装删掉，而是渲染成 `已停用` 标记提醒模型不要调用；卡片底部准确写明「已停用 · 系统提示中标记为停用」。
- **即时生效**：绑定、启停、移除后都会重建当前 Agent 及受影响 Agent 的提示词缓存，不用重启、不用重开会话。
- 控制面 `GET /skills` 增加 `view`（当前绑定 + 已安装目录 + 是否可用 + 原因），`POST /skills` 扩展 `bind` / `toggle` / `unbind`，旧请求与响应字段保持兼容。

## 独立「技能」页

- 侧栏与顶部标签栏新增顶层「技能」，旧的内嵌技能区从「规则与人格」右侧移除，人格提示词与记忆规则卡片不再被技能列表挤占。
- 版式按苹果式材质与层级重做：页头「AGENT 能力」+ 大标题 + 一句话说明 + 三项指标（启用中 / 已绑定 / 可添加）+ 主按钮「添加技能」；下面一条连接状态，再下面两列卡片网格。
- 每张已绑定卡片显示图标、技能名、版本、来源、模型可调用标签、描述、启用开关、状态说明与「移除」；停用态整卡降亮度但保持可读；添加瓦片在网格末尾。
- **添加技能**弹窗支持名称/用途/来源搜索、来源标签（运行时 / 内置 / 项目等）、已安装总数、已添加置灰；打开时即时拉取真实目录，搜索与绑定都是真接口。
- 浅色 / 深色 / 窄屏单列都能读；开关是 `role=switch` 且带 `aria-checked`，键盘可聚焦，支持 `prefers-reduced-motion`。

## 测试与实机验收

- 新增 `test/skills-catalog.spec.ts`（3 条）：目录归一化、宿主服务缺失/抛错降级、`GET /skills` 合并绑定与目录、停用技能提示词渲染。
- `npm test` **255 / 255**、`npm run self-test` 56 / 56、`npm run typecheck`（host + client）、`npm run build`、`npm run check:client`、`npm run preview:build` 全部通过。
- 在隔离的 DSH 0.4.0-rc.1 宿主（独立 `DSH_HOME`、独立 profile、13999 端口）里实跑：打开「技能」页，看到真实 5 个已安装技能；弹窗搜索 `windows` 只剩 `diagnose-windows-sandbox-acl`；通过 UI 绑定 → 指标变为 2/2/3 → 系统提示出现该技能；停用 office → `已停用` 标记生效；再启用 → 标记消失；移除测试技能 → 卡片、指标、系统提示同步恢复。未触碰真实 profile 与真实记忆库。

## 升级

更新到 0.6.21 后重启 DSH 即可，无需改配置；数据库 schema 无变化。
