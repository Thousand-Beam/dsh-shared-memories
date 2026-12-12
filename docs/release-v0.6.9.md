# v0.6.9 发版说明

两处「平时没事、用久了才发作」的问题。

## 修了什么

1. **一整理就卡界面**：近似聚类对每一行都遍历所有簇的所有成员算 Jaccard，7.7k 条要 121 秒；而它是同步调用，跑在宿主进程事件循环上，这段时间 HTTP 请求全部排队，界面停在「载入历史…」。改成前缀过滤，判定语义不变（仍按出现顺序并入第一个相似簇），每行只算一次归一化与 token。同一库实测 **121,527 ms → 359 ms**。
2. **压缩历史后整机只读**：`npm run compact` 会移除 `snap/*` 标签，而完整性校验拿 `git show snap/<id>` 当基准，引用不存在就抛 RestoreError，所有写入被拒（degraded）。现在先 `rev-parse --verify` 探引用，不在就跳过校验并告警，工作区数据照旧按清单重放。

## 变更

- 整理间隔默认 30 → 60 分钟（`memory.consolidate.intervalMinutes`）。
- `npm run maintain` 收尾做一次 `wal_checkpoint(TRUNCATE)`，避免 WAL 文件持续膨胀。

## 验证

- typecheck 0 错、build exit 0、`npm test` 238/238、self-test 57/57、check:client ✔。
- 新增差分测试：前缀过滤聚类与暴力聚类分组完全一致。把前缀过滤关掉，这条测试立刻失败。
