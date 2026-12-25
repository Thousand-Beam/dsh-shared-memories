/**
 * dsh-shared-memories — 派生状态文件清理
 * ---------------------------------------------------------------------------
 * 从 purge.ts 拆出的 persona/<id>.json 与 state/*.json 引用清理：这些文件由快照
 * 模块打包进 git，库里删干净后仍可能被下一次 distill 顺着绑定认回人格。
 * 改写统一走 atomicReplace，任何失败只记进 failures / warn，不上抛。
 */

import { readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'

import { isSafeScopeToken } from '../../../shared/scope.js'
import { atomicReplace, messageOf } from './atomic-file.js'

/** 与快照引擎落文件名一致：`persona/<sanitizeName(id)>.json`。删除必须用同一套消毒。 */
function sanitizeName(value: string): string {
  return value.replace(/[^0-9A-Za-z._-]/g, '_').slice(0, 120) || 'anonymous'
}

/**
 * 派生状态：persona/<agent>.json 与 state/*.json 里的引用。
 *
 * 这些文件由快照模块打包进 git；库里删干净、它们还在的话，
 * 恢复后的下一次 distill 会顺着绑定关系把"人格"重新认回来。
 */
export async function scrubDerivedState(options: {
  root: string
  workspaceId: string
  agentId: string
  sessionId?: string
  warn: (message: string) => void
  failures: string[]
}): Promise<void> {
  const { root, workspaceId, agentId, sessionId, warn, failures } = options

  // persona 文件 key 与 persona_state 行一样可能混用「人格 id」与「会话 id」两套
  // 空间（继承路径、历史数据、手动改绑），两个都要按快照引擎的 sanitizeName 消毒后
  // 删除；漏掉一个，「销毁了但 persona/<id>.json 还在」会被下一次快照漫游到别的
  // 机器复活（P0-C）。
  const idKeys = [...new Set([agentId, sessionId].filter((v): v is string => typeof v === 'string' && v !== ''))]
  for (const key of idKeys) {
    // 文件路径由 id 拼成，必须先过 scope 令牌校验——`../` 之类的穿越字符会把
    // `persona/<id>.json` 变成删到 persona/ 之外的文件。
    if (!isSafeScopeToken(key)) {
      failures.push(`id 含非法字符，跳过人格文件删除：${key}`)
      warn(`id 含非法字符，跳过人格文件删除：${key}`)
      continue
    }
    const personaFile = join(root, 'persona', `${sanitizeName(key)}.json`)
    try {
      await rm(personaFile, { force: true })
    } catch (cause) {
      failures.push(`删人格文件失败：${messageOf(cause)}`)
      warn(`删人格文件失败 ${personaFile}：${messageOf(cause)}`)
    }
  }

  const identityFile = join(root, 'state', 'persona-identity.json')
  await scrubJson(identityFile, (doc) => {
    const identities = Array.isArray(doc.identities) ? (doc.identities as Record<string, unknown>[]) : []
    const kept = identities.filter(
      (row) => !idKeys.includes(row.agentId as string) && !idKeys.includes(row.personaId as string) && row.workspaceId === workspaceId,
    )
    return { ...doc, identities: [...kept, ...identities.filter((row) => row.workspaceId !== workspaceId)] }
  }, warn, failures)

  const agentsFile = join(root, 'state', 'agents.json')
  await scrubJson(agentsFile, (doc) => {
    const agents = Array.isArray(doc.agents) ? (doc.agents as Record<string, unknown>[]) : []
    return { ...doc, agents: agents.filter((row) => !idKeys.includes(row.agentId as string)) }
  }, warn, failures)
}

/** 读 JSON → 交给 transform → 原子写回。任何一步失败都只记录，不上抛。 */
async function scrubJson(
  file: string,
  transform: (doc: Record<string, unknown>) => Record<string, unknown>,
  warn: (message: string) => void,
  failures: string[],
): Promise<void> {
  let raw: string
  try {
    raw = await readFile(file, 'utf8')
  } catch {
    // 文件不存在 = 没什么可清，正常。
    return
  }
  let doc: Record<string, unknown>
  try {
    const parsed: unknown = JSON.parse(raw)
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return
    doc = parsed as Record<string, unknown>
  } catch (cause) {
    failures.push(`解析失败：${file}：${messageOf(cause)}`)
    warn(`状态文件损坏，跳过 ${file}：${messageOf(cause)}`)
    return
  }
  try {
    const next = transform(doc)
    const outcome = await atomicReplace(file, `${JSON.stringify(next, null, 2)}\n`, warn)
    if (outcome === 'failed') failures.push(`状态文件未改写：${file}`)
  } catch (cause) {
    failures.push(`写状态文件失败：${file}：${messageOf(cause)}`)
    warn(`写状态文件失败 ${file}：${messageOf(cause)}`)
  }
}
