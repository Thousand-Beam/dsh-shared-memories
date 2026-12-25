/**
 * dsh-shared-memories — journal 物理剔除与墓碑追加
 * ---------------------------------------------------------------------------
 * 从 purge.ts 拆出的 journal 清理：扫描所有设备分片，物理剔除属于该 Agent 的
 * 记录（含通过 entityId 传递闭包归属的 version.*），改写走原子替换；最后追加
 * `agent.purge` 墓碑。事务/写盘顺序与日志文案与原实现一致。
 */

import { mkdir, readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'

import { atomicReplace, messageOf } from './atomic-file.js'

interface JournalRecordShape {
  readonly seq?: number
  readonly lc?: number
  readonly op?: string
  readonly workspaceId?: string
  readonly agentId?: string
  readonly entityId?: string
  readonly personaId?: string
  readonly [key: string]: unknown
}

interface PurgeJournalOptions {
  readonly root: string
  readonly workspaceId: string
  readonly agentId: string
  /**
   * 这个人格名下所有实体 id。
   *
   * 为什么不能只按 agentId 过滤：`version.open` / `version.close` 这两类记录
   * 属于实体而不是某次操作，**只带 entityId、不带 agentId**（见
   * `src/host/memory/timetree.ts` 的 `buildJournalOps`）。少了这一条，
   * 库里删干净了、journal 里还留着正文，下次 replay 全部回来。
   */
  readonly entityIds: ReadonlySet<string>
  readonly at: number
  readonly warn: (message: string) => void
  readonly failures: string[]
}

/** 逐文件剔除属于该 Agent 的记录，最后追加墓碑（墓碑也写进当天文件）。 */
export async function purgeJournal(options: PurgeJournalOptions): Promise<{ files: number; records: number; tombstone: boolean }> {
  const { root, workspaceId, agentId, warn, failures } = options
  const entityIds = new Set(options.entityIds)
  const devicesDir = join(root, 'journal', 'devices')
  let devices: string[]
  try {
    devices = await readdir(devicesDir)
  } catch {
    // 目录不存在 = 从未写过日志，属于正常状态（全新机器）。
    return { files: 0, records: 0, tombstone: await appendTombstone({ root, workspaceId, agentId, at: options.at }) }
  }

  const files: string[] = []
  for (const device of devices) {
    const dir = join(devicesDir, device)
    try {
      const names = (await readdir(dir)).filter((name) => name.endsWith('.jsonl'))
      for (const name of names) files.push(join(dir, name))
    } catch {
      continue
    }
  }

  // 归属判定必须带工作区：personaId / agentId 都不是全局唯一，而是按 workspace 隔离的
  // （persona.bind 用 personaId，entity.upsert 用 agentId）。只按 `personaId === agentId`
  // 会把另一个 workspace 里同名人格的绑定记录也误删。
  //
  // 三条分支对 workspaceId 的处理不同：
  // - entity 分支：entityId 是 ULID 全局唯一，且 entityIds 集合在删库前由
  //   `SELECT ... WHERE workspace_id AND agent_id` 播种，天然带 workspace 归属，
  //   不需要再查 workspaceId（version.open/close 只带 entityId、不带 workspaceId）。
  // - agent / persona 分支：必须显式 `workspaceId === workspaceId` 匹配。对
  //   `workspaceId === undefined` 默认放行是危险的——一条只带 agentId 没带
  //   workspaceId 的记录无法证明属于本工作区，物理销毁时会无差别剔除。
  const matches = (record: JournalRecordShape): boolean => {
    const explicitWs = record.workspaceId === workspaceId
    const mineByAgent = record.agentId === agentId && explicitWs
    const mineByEntity = typeof record.entityId === 'string' && entityIds.has(record.entityId)
    // persona.bind 记录带的是 personaId：不按它过滤，销毁后绑定还在，会话照样"继承"这个人。
    const mineByPersona = record.personaId === agentId && explicitWs
    return mineByAgent || mineByEntity || mineByPersona
  }

  // 第一遍：传递闭包收集本 agent 名下的 entityId。
  // version.open / version.close 只带 entityId、不带 agentId，只能靠"entityId 已属于
  // 本 agent"来归属；而 entityId 的来源有两处：删库前抓到的 options.entityIds，以及
  // journal 里带 agentId 的 entity.upsert 等记录。两处都可能不完整（库已删空、且上一轮
  // 已把 entity.upsert 清掉时只剩 version.*），所以反复迭代直到集合不再增长，避免
  // "entityId 出现在后面才处理的文件里"导致的漏收。
  let grew = true
  while (grew) {
    grew = false
    for (const file of files) {
      let raw: string
      try {
        raw = await readFile(file, 'utf8')
      } catch {
        continue
      }
      for (const line of raw.split('\n')) {
        if (line.trim() === '') continue
        let record: JournalRecordShape
        try {
          record = JSON.parse(line) as JournalRecordShape
        } catch {
          continue
        }
        const eid = typeof record.entityId === 'string' ? record.entityId : undefined
        if (eid === undefined) continue
        // 归属条件：记录本身属于本 agent（entity.upsert 等带 agentId 且 workspaceId 显式匹配），
        // 或记录的 entityId 已经在本 agent 名下（version.* 引用它）。
        // agentId 可能跨 workspace 重复（如 persona id），必须显式 workspaceId 匹配。
        const mine = (record.agentId === agentId && record.workspaceId === workspaceId) || entityIds.has(eid)
        if (mine && !entityIds.has(eid)) {
          entityIds.add(eid)
          grew = true
        }
      }
    }
  }

  // 在改写文件前扫描全 journal 最大 lc：改写会删掉本 agent 的记录，改写后再扫
  // 会漏掉它们的 lc，导致墓碑 lc 偏低（单设备时退化成 1，跨设备 replay 时其他
  // 设备的 upsert 仍可能排在墓碑后把 agent 复活）。
  const maxLc = await scanJournalMaxLc(devicesDir)

  let rewritten = 0
  let records = 0
  for (const file of files) {
    let raw: string
    try {
      raw = await readFile(file, 'utf8')
    } catch (cause) {
      failures.push(`读 journal 失败：${file}：${messageOf(cause)}`)
      warn(`读 journal 失败，跳过 ${file}：${messageOf(cause)}`)
      continue
    }
    const lines = raw.split('\n').filter((line) => line.trim() !== '')
    const kept: string[] = []
    let removed = 0
    for (const line of lines) {
      let record: JournalRecordShape
      try {
        record = JSON.parse(line) as JournalRecordShape
      } catch {
        kept.push(line)
        continue
      }
      if (matches(record)) {
        removed++
        continue
      }
      kept.push(line)
    }
    if (removed === 0) continue

    const outcome = await atomicReplace(file, kept.map((line) => `${line}\n`).join(''), warn)
    if (outcome === 'failed') {
      // 文件没改写成功 = 正文还在。这必须算失败，否则前端会显示"已销毁"。
      failures.push(`journal 未改写：${file}（残留 ${removed} 条）`)
      continue
    }
    rewritten++
    records += removed
  }

  const tombstone = await appendTombstone({ root, workspaceId, agentId, at: options.at, baseLc: maxLc })
  return { files: rewritten + (tombstone ? 1 : 0), records, tombstone }
}

/** 扫描所有设备的 journal，取最大 Lamport 逻辑时钟（无记录返回 0）。 */
async function scanJournalMaxLc(devicesDir: string): Promise<number> {
  let maxLc = 0
  let devices: string[]
  try {
    devices = await readdir(devicesDir)
  } catch {
    return 0
  }
  for (const device of devices) {
    const dir = join(devicesDir, device)
    let names: string[]
    try {
      names = (await readdir(dir)).filter((name) => name.endsWith('.jsonl'))
    } catch {
      continue
    }
    for (const name of names) {
      let raw: string
      try {
        raw = await readFile(join(dir, name), 'utf8')
      } catch {
        continue
      }
      for (const line of raw.split('\n')) {
        if (line.trim() === '') continue
        try {
          const record = JSON.parse(line) as JournalRecordShape
          if (typeof record.lc === 'number' && record.lc > maxLc) maxLc = record.lc
        } catch {
          continue
        }
      }
    }
  }
  return maxLc
}

/** 扫描 purge 设备的墓碑最大 seq（无记录返回 0）。 */
async function scanPurgeMaxSeq(purgeDir: string): Promise<number> {
  let maxSeq = 0
  let names: string[]
  try {
    names = (await readdir(purgeDir)).filter((name) => name.endsWith('.jsonl'))
  } catch {
    return 0
  }
  for (const name of names) {
    let raw: string
    try {
      raw = await readFile(join(purgeDir, name), 'utf8')
    } catch {
      continue
    }
    for (const line of raw.split('\n')) {
      if (line.trim() === '') continue
      try {
        const record = JSON.parse(line) as JournalRecordShape
        if (typeof record.seq === 'number' && record.seq > maxSeq) maxSeq = record.seq
      } catch {
        continue
      }
    }
  }
  return maxSeq
}

/** 追加墓碑。失败返回 false（不抛），由调用方决定是否重试。 */
export async function appendTombstone(options: {
  root: string
  workspaceId: string
  agentId: string
  at: number
  /** 已知的 journal 最大 lc（由调用方在改写文件前扫描），墓碑取它 +1。 */
  baseLc?: number
}): Promise<boolean> {
  const { root, workspaceId, agentId, at } = options
  const devicesDir = join(root, 'journal', 'devices')
  const today = new Date(at).toISOString().slice(0, 10)
  const dir = join(devicesDir, 'purge')
  const file = join(dir, `${today}.jsonl`)
  // Lamport 逻辑时钟：墓碑必须排在所有现有记录之后，否则跨设备 replay 时
  // 其他设备的 upsert（lc 更大）会排在墓碑（lc=0）后面，把已销毁的 Agent 复活。
  // 这里取全 journal 最大 lc + 1，让墓碑在因果序里压过所有已落盘的记录。
  // baseLc 由 purgeJournal 在改写前扫描传入——改写会删掉本 agent 的记录，
  // 若改写后再扫会漏掉它们的 lc，单设备时墓碑退化成 lc=1。
  const lc = (options.baseLc ?? (await scanJournalMaxLc(devicesDir))) + 1
  // seq 递增：墓碑虽绕过 Journal 落盘，但 purge 设备内仍需唯一递增的 seq。
  // 否则 readMerged({sinceSeq:{purge:n}}) 会一次跳过所有墓碑（它们都 seq=1），
  // 被销毁的 agent 在增量回放时复活（P2-I）。第一个墓碑 seq=1（readDevice 的
  // seq > 0 过滤要求 seq 必须 >=1），后续每次 +1。
  const seq = (await scanPurgeMaxSeq(dir)) + 1
  const tombstone = JSON.stringify({
    v: 1,
    lc,
    seq,
    op: 'agent.purge',
    workspaceId,
    agentId,
    at,
    device: 'purge',
  })

  try {
    await mkdir(dir, { recursive: true })
    let existing = ''
    try {
      existing = await readFile(file, 'utf8')
    } catch {
      existing = ''
    }
    const sep = existing === '' || existing.endsWith('\n') ? '' : '\n'
    // 墓碑用追加语义，但同样走"临时文件 + rename"，避免追加一半断电留下坏行。
    await atomicReplace(file, `${existing}${sep}${tombstone}\n`, () => undefined)
    const verify = await readFile(file, 'utf8')
    return verify.includes(tombstone)
  } catch {
    return false
  }
}
