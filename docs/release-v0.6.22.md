# v0.6.22 — 快照不再需要 Git：纯本地副本 + 延迟重建

这次把快照层整个换掉了：不再用 Git 仓库、不再 commit、不再打 tag、不再 Pin，也不要求本机装 Git。快照就是数据根 `repo.path` 里的普通文件副本，带一份逐文件 sha256 的 `manifest.json`；回退靠复制回受管文件和截断 journal，重启后从日志全量重建派生库。

## 改了什么

- **纯本地副本快照**：`SnapshotEngine` 把受管文件复制到 `snapshots/<id>/files/`，写 `manifest.json`（格式 v2，含每个文件的 sha256、字节数、类型），按最新 `snapshot.keep`（默认 3 份）保留。写入先落暂存目录，校验通过后整目录改名提交，失败会清理暂存；没有 Git 子进程、没有 tag/远端/同步。
- **删掉 Git 概念**：`src/host/snapshot/git.ts` 已删除；配置移除 `repo.autoInit`、`repo.authorName`、`repo.authorEmail`、`repo.timeoutMs`、`snapshot.pinProtected`；`POST /snapshots/pin` 返回 404；界面里的 commit/tag/Pin/Pushed 字段全部去掉。`snapshot.keep` 默认从 5 改为 3。
- **快照只装受管状态**：journal（记忆时间树与所有可回放操作）、`persona/`、`rules/`、`state/`（总览/技能/用户画像/身份绑定）与隔离区记录；不打包 `memory.db*`（启动时由 journal 重建），也不读取工作区会话日志。
- **回退更稳**：先拍一份 `pre-rollback` 保护快照并返回 `safetySnapshotId`，再覆盖受管文件、在写闸门内追加 `journal.truncate` 墓碑截断回退点后的记录。整个回退不删运行中的 SQLite 文件；改为写 `.derived-reset-pending` 标记，下次启动在开库前调 `applyPendingDerivedReset(root)` 清理 `memory.db`/`-wal`/`-shm` 并全量重放。重启前 `/save` 返回 400 `rollback-pending`，重启后自动恢复。
- **修掉一个真实死锁**：回退需要在 journal 写闸门里写截断墓碑，但普通 `append()` 仍会等待同一道闸门，导致 `/snapshots/rollback` 永不返回。新增显式 `journal.appendWithinGate()` 仅供闸门内部流程使用，普通写入照常在闸门外排队；新增回归测试覆盖「闸门内写入必须挂起到释放」与「回退 1.5 秒内返回并留下墓碑」。
- **恢复直接对齐副本**：开机不再有 `pulling` 阶段，`verifying → replaying → ready`；先校验并对齐 manifest v2 的受管文件，再重放 journal、回灌 JSON 状态。恢复完成前依然拒绝新对话。
- **旧快照处理**：manifest v1（原来的 Git 快照）读取端只忽略、不迁移、不自动删除。升级后建议先手动保存一份新的本地副本；确认不需要旧的 Git 快照与 `.git` 目录后，可自行清理它们。

## 升级说明

1. 更新到 0.6.22 并重启 DSH。
2. 旧的 Git 快照不会显示在新时间轴里，这是预期行为；数据根里的记忆/journal/人格等当前状态照常加载。手动保存一次即可开始新的本地副本链。
3. 若配置里还写着 `repo.autoInit`、`repo.authorName`、`repo.authorEmail`、`repo.timeoutMs`、`snapshot.pinProtected`，它们已不再生效，可从配置中删掉；`snapshot.keep` 不写时默认 3。
4. 回退之后需要重启 DSH 让派生库重建；重启前界面会暂停新快照并给出提示。

## 测试与实机验收

- `npm test` **261 / 261**、`npm run self-test` 56 / 56、`npm run typecheck`（host + client）、`npm run build`、`npm run check:client`、`npm run preview:build` 全通过。
- 重写了 `test/manifest-drift.spec.ts`、`test/rollback-reset.spec.ts`、`test/doctor.spec.ts` 与 `test/routes.spec.ts` 的相关用例，并新增回退写闸门不死锁的回归测试。
- 隔离的 DSH 0.4 宿主（独立 `DSH_HOME`/profile/13999 端口）中实跑：`POST /save` 生成纯本地副本 → 写入临时人格/规则并确认落盘 → `POST /snapshots/rollback` 返回保护快照 `safetySnapshotId`，磁盘恢复旧人格与原规则卡 → pending 时 `/save` 返回 400 `rollback-pending` → 重启后标记被消费、`memory.db` 重建、人格/规则回到回退点、继续保存成功。全程未触碰真实 profile 与真实记忆库。
