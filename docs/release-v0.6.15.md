# v0.6.15 — 纯本地记忆

**这一版移除了多设备自动同步，回到单机本地快照。**

## 为什么

多端同步把 git 当成同步协议，但两台机器各自持续写记忆，冲突不可避免：

- 断网启动时 `git fetch` 失败，会把整机打成 `degraded` 只读；
- 两台机器同时改 `state/*.json` 会 add/add 冲突，rebase 中断停摆。

与其不停打补丁，不如把这个不可靠的功能整个拿掉。

## 改了什么

- 删除 `repo.remote` / `repo.branch` / `repo.deviceId` / `sync.*` / `restore.offlinePolicy` 等配置项与 `isLocalOnly()`；
- 启动不再 pull，快照不再 push；不联网、不碰远端仓库；
- 删除 `POST /sync-interval`、`POST /test-connection` 与面板「测试连接」；
- 删除 `memory_activity` 工具、跨设备活动日志、无痕闸门、远端相关 doctor 检查；
- 设置页「自动快照间隔」改为 `snapshot.intervalSec`；
- 文档与宣传语去掉多端/云端/换机表述。

## 升级

- 已装本插件的机器：更新到 0.6.15 后重启 DSH。
- 若 `cordis.patch.yml` 里还留着 `repo.remote` / `repo.branch` / `repo.deviceId` / `sync.*`，删掉整个 `dsh-shared-memories` 配置块即可（默认值与之前一致：keep=5、intervalSec=300、idleDebounceSec=30）。
- 本地数据目录里的历史提交与快照保持不变，只是不再同步到任何远端。

**完整改动**：见 [CHANGELOG.md](https://github.com/Thousand-Beam/dsh-shared-memories/blob/main/CHANGELOG.md)。
