/**
 * 运行期配置覆盖（settings-overrides.json）
 * ---------------------------------------------------------------------------
 * 为什么不是直接改配置文件：宿主把 `dsh-shared-memories.yml` 当成插件配置的
 * 唯一来源，插件只有读通道，没有写回通道（`Config` 是 Schema，写到一半的 YAML
 * 会让下一次启动整段校验失败）。所以面板里改的值落在**数据根**下的一份
 * overrides 文件里，启动时叠加在配置文件之上。
 *
 * 三条约定：
 *   ① 文件坏了就当没有——读失败、JSON 坏、值越界一律忽略，绝不让一个手滑的
 *      逗号把整个插件拦在门外；
 *   ② 先落盘再改内存——写失败整批拒绝，不留"界面显示改了、实际没生效"的状态；
 *   ③ 只有白名单里的键能进来——未知键直接丢弃，防止历史版本残留的键被当成配置。
 */
import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** 可覆盖的键。加键时同步改 `SPECS` 与设置页字段。 */
export type SettingKey =
  | 'sync.intervalSec'
  | 'snapshot.keep'
  | 'memory.consolidate.intervalMinutes'
  | 'isolation.allowGlobalSearch'

export type SettingValue = number | boolean

export interface SettingSpec {
  readonly key: SettingKey
  readonly kind: 'int' | 'bool'
  readonly min?: number
  readonly max?: number
  /** 设置页字段标题。 */
  readonly label: string
  /** 设置页字段说明。 */
  readonly hint: string
}

export const SPECS: ReadonlyArray<SettingSpec> = [
  {
    key: 'sync.intervalSec',
    kind: 'int',
    min: 30,
    max: 86_400,
    label: '自动快照间隔（秒）',
    hint: '定时保存快照的间隔，30 秒到 24 小时。改完立刻按新间隔重新计时。',
  },
  {
    key: 'snapshot.keep',
    kind: 'int',
    min: 1,
    max: 50,
    label: '保留快照数量',
    hint: '滑动窗口里保留多少个未钉住的快照；更旧的会被清掉，钉住的永远保留。',
  },
  {
    key: 'memory.consolidate.intervalMinutes',
    kind: 'int',
    min: 5,
    max: 1_440,
    label: '记忆整理间隔（分钟）',
    hint: '合并相似记忆、衰减长期未召回条目的周期，5 分钟到 24 小时。',
  },
  {
    key: 'isolation.allowGlobalSearch',
    kind: 'bool',
    label: '允许手动全局检索',
    hint: '关掉后控制台只能看当前 Agent 的记忆；打开后每次全局查询都会签一张短票并留审计。',
  },
]

const FILE = 'settings-overrides.json'
const VERSION = 1

export interface OverridesFile {
  version: number
  values: Partial<Record<SettingKey, SettingValue>>
}

/** 越界 / 类型不符返回 undefined，调用方按"没设过"处理。 */
export function normalizeValue(key: SettingKey, raw: unknown): SettingValue | undefined {
  const spec = SPECS.find((s) => s.key === key)
  if (!spec) return undefined
  if (spec.kind === 'bool') return typeof raw === 'boolean' ? raw : undefined
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return undefined
  const value = Math.trunc(raw)
  if (spec.min !== undefined && value < spec.min) return undefined
  if (spec.max !== undefined && value > spec.max) return undefined
  return value
}

/** 读失败一律返回空表：插件不能因为一个配置文件就起不来。 */
export function loadOverrides(root: string): OverridesFile {
  const empty: OverridesFile = { version: VERSION, values: {} }
  try {
    const parsed = JSON.parse(readFileSync(join(root, FILE), 'utf8')) as unknown
    if (!parsed || typeof parsed !== 'object') return empty
    const raw = (parsed as { values?: unknown }).values
    if (!raw || typeof raw !== 'object') return empty
    const values: Partial<Record<SettingKey, SettingValue>> = {}
    for (const spec of SPECS) {
      const value = normalizeValue(spec.key, (raw as Record<string, unknown>)[spec.key])
      if (value !== undefined) values[spec.key] = value
    }
    return { version: VERSION, values }
  } catch {
    return empty
  }
}

/**
 * 原子写：临时文件 + rename。失败抛出去，由调用方整批拒绝。
 * `values` 是"全量"而不是增量——被删掉的键要真的从文件里消失，否则"恢复默认"会复活。
 */
export function saveOverrides(root: string, values: OverridesFile['values']): void {
  const clean: Partial<Record<SettingKey, SettingValue>> = {}
  for (const spec of SPECS) {
    const value = normalizeValue(spec.key, values[spec.key])
    if (value !== undefined) clean[spec.key] = value
  }
  const target = join(root, FILE)
  const temp = `${target}.tmp`
  writeFileSync(temp, `${JSON.stringify({ version: VERSION, values: clean }, null, 2)}\n`, 'utf8')
  renameSync(temp, target)
}

/**
 * 读出来 → 校验 → 只留白名单。设置页 POST 走这里。
 *
 * `null` 必须**保留**在返回里：它代表"把这条从覆盖层删掉"，是「恢复默认」的
 * 唯一信号。早先版本把 null 直接丢掉，结果恢复默认发过去是个空对象，
 * 下层什么也没删——界面上按钮点了没反应，测试里表现为"回到基线"断言失败。
 */
export function parsePatch(body: unknown): Partial<Record<SettingKey, SettingValue | null>> {
  if (!body || typeof body !== 'object') return {}
  const patch: Partial<Record<SettingKey, SettingValue | null>> = {}
  for (const spec of SPECS) {
    const raw = (body as Record<string, unknown>)[spec.key]
    if (raw === undefined) continue
    // 显式传 null = 恢复默认（从文件里删掉这个键）。
    if (raw === null) {
      patch[spec.key] = null
      continue
    }
    const value = normalizeValue(spec.key, raw)
    if (value === undefined) {
      throw new SettingsError('bad-setting-value', `${spec.label} 的取值不合法（${String(raw)}）`)
    }
    patch[spec.key] = value
  }
  return patch
}

export class SettingsError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.code = code
    this.name = 'SettingsError'
  }
}
