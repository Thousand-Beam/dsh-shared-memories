/**
 * dsh-shared-memories — 控制台领域错误
 * ---------------------------------------------------------------------------
 * 不依赖 HTTP：只携带语义化的 code/message/status。HTTP 层看到它之后会把
 * status 原样写回响应（见 host/http/errors.ts 的 statusOf）。默认 400 表示
 * 「请求参数不对」，503 表示「装配未就绪」，404 表示「目标不存在」。
 */

export class ConsoleError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status = 400,
  ) {
    super(message)
    this.name = 'ConsoleError'
  }
}

export function consoleErrorOf(code: string, message: string, status = 400): ConsoleError {
  return new ConsoleError(code, message, status)
}
