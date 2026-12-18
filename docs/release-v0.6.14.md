# v0.6.14 — 断网启动不再只读

## 修了什么

**断网启动把整机锁成只读。** 真机场景：开机启动 DSH 时 `git fetch` 撞上网络抖动
（`schannel: server closed abruptly (missing close_notify)`），重试耗尽后按
`offlinePolicy` 的默认值 `degraded-readonly` 把整机降级只读，界面上看到的唯一症状是
「会话策略写入失败（恢复未就绪（degraded），拒绝写入操作：session-policy）」。

现在 `restore.offlinePolicy` 默认改为 `local-only`：拉取失败时按纯本地继续，快照校验、
回放照常跑，记忆读写不受影响；等同步轮询发现网络恢复，再把本地提交补推上去。
想保留严格的「断网只读」行为，可显式把 `restore.offlinePolicy` 设回 `degraded-readonly`。

**「重试」按钮只重画不重试。** 面板横幅上的「重试」此前只是重新拉一次 `/state`，
恢复链路根本没动。新增 `POST /restore/retry`，调用 `RestoreEngine.retry()` 重新
拉取 → 校验 → 回放，成功后写入闸门打开，degraded 状态下也能直接点。

## 验证

- `npm run typecheck` 0 错，`npm run build` 通过（`lib/client.js` 267,020 B）
- `npm test` **256 / 256**，新增 `POST /restore/retry` 路由测试（成功返回 ready / 无引擎 503）
- `restore.offlinePolicy` 默认值已在 `src/config.ts`、README 参数表与配置样例同步
