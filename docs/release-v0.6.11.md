# v0.6.11 — 跨设备活动日志

## 这一版做了什么

记忆库在多台机器之间同步时，原来只有一个「多端会冲突」的提醒，谁在什么时候动过什么，全靠翻 git 历史。
这一版把动作本身记进仓库：

- 每台设备一个分片：`log/devices/<设备>/<年-月>.ndjson`，一行一个 JSON 条目。
- 触发点：快照提交（snapshot）、推送成功/失败（push）、推送被拒需人工处理（conflict）、启动恢复（restore）。
- 条目字段：`ts`、`device`、`kind`、`snapshotId`、`files`、`bytes`、`detail`。
- 分片的理由：单一文件在多台机器同时追加会 git add/add 冲突；分片后每台只写自己的文件，永不冲突。

## 新增工具

`memory_activity`：

| 参数 | 类型 | 说明 |
| --- | --- | --- |
| `limit` | number | 1–100，默认 20 |
| `device` | string | 可选，只看某台设备 |

返回每行形如 `2026-12-12 23:40:00 · QS-NB · snapshot · 20261212234000-QS-NB · 42 文件 · interval`。

## 已知边界

- 活动日志不参与快照完整性校验（`EXCLUDED_DIRS` 里有 `log`）。它在提交之后还会被 push/restore 追加，
  收进清单会让另一台机器恢复时误报 `snapshot-corrupt`。
- 日志按设备分片，`pull` 之后能看到别人的条目；但同一条目不会被去重改写，历史只追加。
- 清理：`log/` 只增不减，需要时手动删旧月份文件即可，删掉不影响恢复（它不是状态）。

## 验证

- `npm run typecheck` exit 0
- `npm run build` exit 0（`lib/client.js` 211,341 B）
- `npm test` 240/240
- `npm run self-test` 全链路通过
