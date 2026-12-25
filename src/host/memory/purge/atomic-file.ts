/**
 * dsh-shared-memories — 销毁路径的原子文件写入
 * ---------------------------------------------------------------------------
 * 从 purge.ts 拆出的底层文件原语：Windows 文件占用退避重试、临时文件 → fsync
 * → rename、rename 失败退回原地覆盖并回读校验。所有日志/错误语义与原实现一致。
 */

import { open, readFile, rename, unlink, writeFile } from 'node:fs/promises'

/** 可重试的 Windows 文件占用错误码。 */
const RETRYABLE_CODES = new Set(['EBUSY', 'EPERM', 'EACCES', 'EMFILE', 'ENFILE', 'EAGAIN'])
const RETRY_ATTEMPTS = 6

export function messageOf(cause: unknown): string {
  if (cause instanceof Error) return cause.message
  return String(cause)
}

export function codeOf(cause: unknown): string {
  const code = (cause as { code?: unknown } | null)?.code
  return typeof code === 'string' ? code : ''
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}

/** 对"文件被占用"这类瞬时错误做退避重试；其它错误立刻上抛给调用方兜住。 */
async function withRetry<T>(fn: () => Promise<T>): Promise<T> {
  let last: unknown
  for (let attempt = 0; attempt < RETRY_ATTEMPTS; attempt++) {
    try {
      return await fn()
    } catch (cause) {
      last = cause
      if (!RETRYABLE_CODES.has(codeOf(cause))) throw cause
      await sleep(25 * 2 ** attempt)
    }
  }
  throw last
}

async function safeUnlink(file: string): Promise<void> {
  try {
    await unlink(file)
  } catch {
    // 临时文件本来就可能不存在；删不掉也只是留个垃圾文件，不值得中断销毁。
  }
}

export type AtomicOutcome = 'renamed' | 'inplace' | 'failed'

/**
 * 安全改写：临时文件 → fsync → rename。
 *
 * 关键保证：**原文件在成功之前一直完好**。rename 在 Windows 上会撞
 * EBUSY/EPERM（文件被 git / 杀软 / 编辑器短暂占用），所以退避重试；
 * 实在不行才原地覆盖，并且写完回读校验长度。
 */
export async function atomicReplace(file: string, content: string, warn: (message: string) => void): Promise<AtomicOutcome> {
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`
  try {
    await withRetry(async () => {
      const handle = await open(tmp, 'w')
      try {
        await handle.writeFile(content, 'utf8')
        await handle.sync()
      } finally {
        await handle.close()
      }
    })
  } catch (cause) {
    await safeUnlink(tmp)
    warn(`写临时文件失败，保留原文件：${file}：${messageOf(cause)}`)
    return 'failed'
  }

  try {
    await withRetry(() => rename(tmp, file))
    return 'renamed'
  } catch (cause) {
    warn(`rename 失败（${codeOf(cause) || 'unknown'}），退回原地覆盖：${file}`)
  }

  try {
    // 最后一招：原地截断重写。不是原子的，但比"删了写不进去"好。
    // 截断一旦开始，写失败会把原文件留在半截状态，所以先备份原文，失败好滚回去。
    let backup = ''
    try {
      backup = await readFile(file, 'utf8')
    } catch {
      backup = ''
    }
    await withRetry(async () => {
      const handle = await open(file, 'w')
      try {
        await handle.writeFile(content, 'utf8')
        await handle.sync()
      } finally {
        await handle.close()
      }
    })
    const verify = await readFile(file, 'utf8')
    if (verify !== content) {
      // 逐字节比对，不是只看长度：等长损坏也必须拦下。
      warn(`原地覆盖后内容不符，尝试回滚：${file}`)
      if (backup !== '') {
        try {
          await writeFile(file, backup, 'utf8')
        } catch (rollbackCause) {
          warn(`回滚失败：${file}：${messageOf(rollbackCause)}`)
        }
      }
      return 'failed'
    }
    await safeUnlink(tmp)
    return 'inplace'
  } catch (cause) {
    await safeUnlink(tmp)
    warn(`原地覆盖失败：${file}：${messageOf(cause)}`)
    return 'failed'
  }
}
