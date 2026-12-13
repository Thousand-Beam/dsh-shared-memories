/**
 * 无痕闸门标记（src/host/snapshot/gate-marker.ts）
 * ---------------------------------------------------------------------------
 * 闸门命中时快照只落本地、不推远端。这个状态**必须能被看见**——真机事故里它静默
 * 持续了 22 天，界面上唯一症状是「本地与快照时钟偏移 31757 分钟」，等于没有任何
 * 信号。所以命中时写一个标记文件，由 doctor 读出来直接显示在面板健康条上。
 *
 * 为什么放在 `.git/` 里（而不是 `state/` 或 `log/`）：
 *   ① 它是**本机**状态，跨设备共享会造成误报（B 机拿 A 机的会话 id 报警）；
 *   ② 放在仓库里会被 `git add -A` 收进快照，命中期间每 5 分钟重写一次 → 一串
 *     marker-only 提交，还会把会话 id 推到远端；
 *   ③ `.git/` 天然不进快照、不参与 sha256 清单、不随同步走。
 */
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export interface GateMarker {
  /** 首次命中的时间戳（毫秒）。 */
  readonly at: number
  /** 命中的无痕会话 id 列表。 */
  readonly sessions: readonly string[]
  /** `ephemeral-leak`：真查到痕迹；`leak-check-failed`：巡检本身出错。 */
  readonly reason: string
}

/** 标记文件路径。`.git` 不存在时（还没 init）写到数据根下，但仍不叫 state/。 */
export function gateMarkerPath(root: string): string {
  return join(root, '.git', 'dsh-snapshot-gate.json')
}

/**
 * 读标记。任何不完整/坏掉的内容都当"没被挡住"——一个坏文件不该让备份永久停摆。
 */
export async function readGateMarker(root: string): Promise<GateMarker | undefined> {
  try {
    const parsed = JSON.parse(await readFile(gateMarkerPath(root), 'utf8')) as unknown
    if (!parsed || typeof parsed !== 'object') return undefined
    const raw = parsed as { at?: unknown; sessions?: unknown; reason?: unknown }
    const at = typeof raw.at === 'number' && Number.isFinite(raw.at) && raw.at > 0 ? raw.at : undefined
    if (at === undefined) return undefined
    const sessions = Array.isArray(raw.sessions)
      ? raw.sessions.filter((item): item is string => typeof item === 'string')
      : []
    const reason = typeof raw.reason === 'string' && raw.reason !== '' ? raw.reason : 'ephemeral-leak'
    return { at, sessions, reason }
  } catch {
    return undefined
  }
}

/** 写标记。失败通过 `onWarn` 冒一条日志——静默失败正是这次事故的形态。 */
export async function writeGateMarker(
  root: string,
  marker: GateMarker,
  onWarn?: (message: string) => void,
): Promise<void> {
  const target = gateMarkerPath(root)
  try {
    await mkdir(join(root, '.git'), { recursive: true })
    await writeFile(target, `${JSON.stringify(marker, null, 2)}\n`, 'utf8')
  } catch (cause) {
    onWarn?.(`写无痕闸门标记失败：${cause instanceof Error ? cause.message : String(cause)}`)
  }
}

/** 闸门放行后清标记。清不掉也只是多一条告警，不当成错误。 */
export async function clearGateMarker(root: string, onWarn?: (message: string) => void): Promise<void> {
  try {
    await rm(gateMarkerPath(root), { force: true })
  } catch (cause) {
    onWarn?.(`清除无痕闸门标记失败：${cause instanceof Error ? cause.message : String(cause)}`)
  }
}
