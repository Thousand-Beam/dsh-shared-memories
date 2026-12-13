/**
 * 无痕闸门的"被挡住"标记。
 *
 * 背景：快照前会巡检无痕会话有没有记忆痕迹。命中就**拒绝快照**——这是对的，
 * 推上去就删不干净了。但旧实现是"静默跳过"：一台机器上的某个会话被误标无痕
 * （或历史遗留痕迹没清），此后每次定时快照都跳过，既没有界面提示、也没有退出码，
 * 用户只能从「时钟偏移 31757 分钟」这种间接症状里发现备份已经停摆三周。
 *
 * 现在的约定：
 *   - 命中闸门时**仍做本地快照**（本地已有这些数据，commit 不会扩大暴露面），只停掉 push；
 *   - 把「谁挡住了、什么时候」写进 `state/snapshot-gate.json`，doctor 与面板能直读；
 *   - 闸门放行后删除标记。
 *
 * 标记放在 state/ 下，因此会跟着仓库同步到其它设备：另一台机器 pull 下来就知道
 * 「这台机器的备份停在什么状态」，不用去猜。
 */
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export interface GateMarker {
  /** 判定被挡住的时间。 */
  readonly at: number
  /** 有记忆痕迹的无痕会话 id。 */
  readonly sessions: readonly string[]
  /** 预留：目前只有 'ephemeral-leak'。 */
  readonly reason: string
}

function markerPath(root: string): string {
  return join(root, 'state', 'snapshot-gate.json')
}

/** 读标记；没有、坏了、字段不全都当"没被挡住"——不能因为一个坏文件停掉备份。 */
export async function readGateMarker(root: string): Promise<GateMarker | undefined> {
  try {
    const raw = await readFile(markerPath(root), 'utf8')
    const parsed = JSON.parse(raw) as { at?: unknown; sessions?: unknown; reason?: unknown }
    if (typeof parsed.at !== 'number') return undefined
    const sessions = Array.isArray(parsed.sessions)
      ? parsed.sessions.filter((item): item is string => typeof item === 'string')
      : []
    return {
      at: parsed.at,
      sessions,
      reason: typeof parsed.reason === 'string' ? parsed.reason : 'ephemeral-leak',
    }
  } catch {
    return undefined
  }
}

/** 写标记（先写临时文件再改名，避免半截 JSON 被别的进程读到）。 */
export async function writeGateMarker(root: string, marker: GateMarker): Promise<void> {
  const target = markerPath(root)
  try {
    await mkdir(join(root, 'state'), { recursive: true })
    const tmp = `${target}.tmp`
    await writeFile(tmp, `${JSON.stringify(marker, undefined, 2)}\n`, 'utf8')
    await rename(tmp, target)
  } catch {
    // 写不进去只是少一个提示，不能让快照链路失败。
  }
}

/** 闸门放行后清标记。 */
export async function clearGateMarker(root: string): Promise<void> {
  try {
    await rm(markerPath(root), { force: true })
  } catch {
    // 同上：清不掉不影响正确性。
  }
}
