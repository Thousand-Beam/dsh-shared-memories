/**
 * dsh-shared-memories — 控制台样式（client/styles.ts）
 * ---------------------------------------------------------------------------
 * 为什么是"字符串 + 运行时注入 <style>"，而不是 `.css` 文件或 Tailwind：
 *
 *   1. 客户端产物由 `scripts/wrap-client.mjs` 用 esbuild 打成**一个 CJS 文件**塞进
 *      宿主的 `__ModuleLoader__`。CSS import 会变成第二个 output，外壳不管它，
 *      样式就静默丢了——这正是上一版真机"裸奔"的原因；
 *   2. 宿主页面不保证加载 Tailwind，CDN 更不行（离线 + 内网环境直接白给）；
 *   3. 一个 `<style id>` 注入，热重载时靠 id 去重，不重复堆 DOM。
 *
 * 配色策略：**只借宿主的主题令牌，不自己发明颜色**。
 * `--dsw-alias-*` 是宿主 Theme 服务暴露的变量（浅/深色由宿主管），
 * 每个变量都带一个兜底值，所以：
 *   • 在宿主里 → 跟随宿主主题，深浅色自动正确；
 *   • 在本地预览（没有宿主令牌）→ 落到兜底值，`.dark` 下自动切深色。
 */


import { TOKENS_CSS } from './styles/tokens.js'
import { LAYOUT_CONTROLS_CSS } from './styles/layout-controls.js'
import { STATES_OVERLAYS_CSS } from './styles/states-overlays.js'
import { MENUS_FEEDBACK_CSS } from './styles/menus-feedback.js'
import { SESSION_ANIMATION_CSS } from './styles/session-animation.js'
import { HOST_SHELL_CSS } from './styles/host-shell.js'
import { TYPOGRAPHY_SETTINGS_CSS } from './styles/typography-settings.js'
import { PROMPT_CARDS_CSS } from './styles/prompt-cards.js'
import { SKILLS_PAGE_CSS } from './styles/skills-page.js'

/** 注入用的 id：既做去重键，也方便在 DevTools 里一眼找到这块样式。 */
export const CONSOLE_STYLE_ID = 'dsh-shared-memories/console.css'

export const CONSOLE_CSS =
  '\n' +
  [
    TOKENS_CSS,
    LAYOUT_CONTROLS_CSS,
    STATES_OVERLAYS_CSS,
    MENUS_FEEDBACK_CSS,
    SESSION_ANIMATION_CSS,
    HOST_SHELL_CSS,
    TYPOGRAPHY_SETTINGS_CSS,
    PROMPT_CARDS_CSS,
    SKILLS_PAGE_CSS,
  ].join('\n') +
  '\n'

/**
 * 注入样式表。幂等：同一个 `document` 里只会有一个 `<style>`，
 * 面板被宿主反复挂载/卸载也不会堆出一串重复样式。
 */
export function installConsoleStyles(target?: Document): () => void {
  const doc = target ?? (typeof document === 'undefined' ? undefined : document)
  if (!doc || !doc.head) return () => undefined
  // 已经有实例装过：复用它的样式，但不替它卸载（谁装谁删）。
  if (doc.getElementById(CONSOLE_STYLE_ID) !== null) return () => undefined
  const style = doc.createElement('style')
  style.id = CONSOLE_STYLE_ID
  style.textContent = CONSOLE_CSS
  doc.head.append(style)
  // 返回卸载函数：0.3 起样式由框架在挂载时安装、卸载时回收，
  // 调用方把它交给 `ctx.effect`，插件停用后 <head> 里不留孤儿 <style>。
  return () => void style.remove()
}
