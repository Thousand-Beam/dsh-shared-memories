/**
 * 设置页的读写控制器：基线值、覆盖层套用、读生效值、写覆盖（先落盘再改内存）。
 * ---------------------------------------------------------------------------
 * 覆盖层只改 config 上四个字段的原地值；runtime.intervalSec 单独记一份，
 * 改完由调用方通过 applyInterval 重挂定时器。
 */

import type { Config as SharedConfig } from '../../config.js'
import {
  SPECS as SETTING_SPECS,
  loadOverrides,
  mergePatch,
  resolveValues,
  saveOverrides,
  type SettingKey,
  type SettingValue,
} from '../settings-overrides.js'
import type { Runtime } from './runtime.js'

export interface SettingsController {
  readSettings(): {
    values: Record<SettingKey, SettingValue>
    baseline: Record<SettingKey, SettingValue>
    overridden: SettingKey[]
    specs: typeof SETTING_SPECS
  }
  updateSettings(patch: Partial<Record<SettingKey, SettingValue | null>>): ReturnType<SettingsController['readSettings']>
  applyOverrideValues(values: Partial<Record<SettingKey, SettingValue>>): void
}

export function createSettingsController(
  runtime: Runtime,
  config: SharedConfig,
  applyInterval: (seconds: number) => void,
): SettingsController {
  const root = runtime.root

  /**
   * 设置页的「基线值」= 配置文件里写的值。必须在套用 overrides 之前抓，
   * 否则页面上「默认」和「当前」永远是同一个数，用户看不出自己覆盖过什么。
   */
  const settingBaseline: Record<SettingKey, SettingValue> = {
    'snapshot.intervalSec': config.snapshot.intervalSec,
    'snapshot.keep': config.snapshot.keep,
    'memory.consolidate.intervalMinutes': config.memory.consolidate.intervalMinutes,
    'isolation.allowGlobalSearch': config.isolation.allowGlobalSearch,
  }

  /**
   * 套用覆盖层。只动 config 上那四个字段的原地值——用到它们的三处
   * （定时器、快照引擎、整理器、全局检索判定）都是"每次用的时候重新读"，
   * 所以改完立刻生效，不需要重建任何组件。
   */
  const applyOverrideValues = (values: Partial<Record<SettingKey, SettingValue>>): void => {
    // 缺的键回落基线：用户点「恢复默认」时必须真的回到配置文件里的值，
    // 不能只是"不再覆盖"却保留着上一次写进内存的旧数。
    const resolved = resolveValues(settingBaseline, values)
    runtime.intervalSec = resolved['snapshot.intervalSec'] as number
    config.snapshot.keep = resolved['snapshot.keep'] as number
    config.memory.consolidate.intervalMinutes = resolved['memory.consolidate.intervalMinutes'] as number
    config.isolation.allowGlobalSearch = resolved['isolation.allowGlobalSearch'] as boolean
    // 快照引擎在构造时把 keep 拷进私有字段，光改 config 它不会跟着变。
    runtime.snapshots?.applyKeep?.(config.snapshot.keep)
  }

  /** 启动时套一次：读不出来的文件当没配过（见 settings-overrides.ts 的约定）。 */
  const bootOverrides = loadOverrides(root)
  applyOverrideValues(bootOverrides.values)

  /** 读生效值 + 基线 + 哪些被覆盖过。设置页拿它渲染表单与「已覆盖」标签。 */
  const readSettings = (): {
    values: Record<SettingKey, SettingValue>
    baseline: Record<SettingKey, SettingValue>
    overridden: SettingKey[]
    specs: typeof SETTING_SPECS
  } => {
    // 生效值从内存读（改了立刻生效），"是否覆盖"从**文件里的键**判定：
    // 只比数值的话，把某键存成等于基线的值后它就变成删不掉的僵尸键，
    // 界面上连「恢复默认」都不给。
    const values = resolveValues(settingBaseline, {
      'snapshot.intervalSec': runtime.intervalSec,
      'snapshot.keep': config.snapshot.keep,
      'memory.consolidate.intervalMinutes': config.memory.consolidate.intervalMinutes,
      'isolation.allowGlobalSearch': config.isolation.allowGlobalSearch,
    })
    const stored = loadOverrides(root).values
    return {
      values,
      baseline: settingBaseline,
      overridden: SETTING_SPECS.filter((spec) => stored[spec.key] !== undefined).map((spec) => spec.key),
      specs: SETTING_SPECS,
    }
  }

  /**
   * 写设置：`null` 表示恢复默认。顺序是"先落盘、再改内存、最后重挂定时器"——
   * 落盘抛错时内存一个字节都没动，不会出现界面显示改了、重启又变回去。
   */
  const updateSettings = (
    patch: Partial<Record<SettingKey, SettingValue | null>>,
  ): ReturnType<typeof readSettings> => {
    const next = mergePatch(loadOverrides(root).values, patch)
    // 空 patch（或全是未知键）不该触发一次落盘：前端每次开面板都会拉一次设置，
    // 没有改动却重写文件只会制造无谓的 mtime 变化。
    if (Object.keys(patch).length > 0) saveOverrides(root, next)
    const beforeInterval = runtime.intervalSec
    applyOverrideValues(next)
    if (runtime.intervalSec !== beforeInterval) applyInterval(runtime.intervalSec)
    return readSettings()
  }

  return { readSettings, updateSettings, applyOverrideValues }
}
