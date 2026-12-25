/**
 * dsh-shared-memories — HTTP 请求体解析与响应工具
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import { ApiError } from './errors.js'

/**
 * D-06：audit_id 主键不能只用毫秒时间戳——并发请求同毫秒会撞 PRIMARY KEY 抛异常，
 * 让读路由（GET /memories）里的审计写把整个请求打成 500。加一段随机尾缀消碰撞。
 */
function auditId(now = Date.now()): string {
  return `aud_${now.toString(36)}_${Math.random().toString(36).slice(2, 10)}`
}

function ok(data: unknown): { ok: true; data: unknown } {
  return { ok: true, data }
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  if (res.headersSent) return
  const text = JSON.stringify(body)
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.end(text)
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const text = await readBody(req)
  if (!text.trim()) return {}
  try {
    const parsed = JSON.parse(text) as unknown
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {}
  } catch {
    throw new ApiError('bad-json', '请求体不是合法 JSON')
  }
}

function readBody(req: IncomingMessage, cap = 2 * 1024 * 1024): Promise<string> {
  return new Promise((resolve, reject) => {
    let body = ''
    let bytes = 0
    let settled = false
    req.on('data', (chunk: Buffer) => {
      if (settled) return
      bytes += chunk.length
      if (bytes > cap) {
        // 超限直接拒绝而不是截断：半截 JSON 比明确报错更危险。
        // 不要在这里 req.destroy()——那会在 413 响应写出去之前掐断 socket，
        // 客户端只会看到 ECONNRESET 而非明确的 413。让 reject 的 ApiError 向上
        // 传播，由 dispatch 统一 sendError(413)，随后连接自然结束。
        settled = true
        reject(new ApiError('body-too-large', `请求体超过 ${cap} 字节`, 413))
        return
      }
      body += chunk.toString('utf8')
    })
    req.on('end', () => {
      if (!settled) resolve(body)
    })
    req.on('error', (error) => {
      if (!settled) {
        settled = true
        reject(error)
      }
    })
  })
}

function reqStr(body: Record<string, unknown>, key: string): string {
  const value = str(body[key])
  if (!value) throw new ApiError('missing-field', `缺少字段：${key}`)
  return value
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function num(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/**
 * 把 `barrier.detail`（类型是 `unknown`，因为每个阶段塞进去的东西都不一样：
 * 拉取失败塞 GitResult、重放失败塞记录条数）转成给人看的一行字。
 *
 * 直接 `String(detail)` 会得到 `[object Object]`——这正是状态横幅最不该出现的东西。
 */
function describeDetail(detail: unknown): string {
  if (detail === undefined || detail === null) return ''
  if (typeof detail === 'string') return detail
  if (typeof detail === 'number' || typeof detail === 'boolean') return String(detail)
  if (detail instanceof Error) return detail.message
  try {
    const text = JSON.stringify(detail)
    return text && text !== '{}' ? text : ''
  } catch {
    return ''
  }
}

export { auditId, ok, sendJson, readJson, readBody, reqStr, str, num, describeDetail }
