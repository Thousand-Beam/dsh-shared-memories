/**
 * dsh-shared-memories — 下拉菜单、Toast、代码预览、进度条、加载态与响应式
 * 由 styles.ts 按原顺序拼接回 CONSOLE_CSS；仅搬运，不改动任何 CSS 字节。
 */

export const MENUS_FEEDBACK_CSS = `/* ── 下拉菜单 ───────────────────────────────────────────────────────────── */
.dsm-menu-wrap { position: relative; }
.dsm-agent-btn {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  height: 34px;
  padding: 0 10px 0 6px;
  border: 1px solid var(--dsm-line);
  border-radius: 999px;
  background: var(--dsm-surface);
  color: var(--dsm-text);
  font-size: 12.5px;
  cursor: pointer;
  transition: border-color 140ms ease, box-shadow 140ms ease;
}
.dsm-agent-btn:hover { border-color: var(--dsm-line-strong); box-shadow: var(--dsm-shadow-1); }
.dsm-avatar {
  display: grid;
  place-items: center;
  width: 24px;
  height: 24px;
  border-radius: 99px;
  background: color-mix(in srgb, var(--dsm-accent) 16%, transparent);
  color: var(--dsm-accent);
  font-size: 11px;
  font-weight: 650;
}
.dsm-caret { color: var(--dsm-text-2); font-size: 10px; }
/* 菜单浮在 header 的层叠上下文里，z-index 要比 header 里的其它元素高，
   同时给宽度/高度上限：贴到窗口边缘时不会溢出，条目多了自己滚。 */
.dsm-menu {
  position: absolute;
  top: calc(100% + 6px);
  left: 0;
  z-index: 90;
  width: max-content;
  min-width: 200px;
  max-width: min(300px, calc(100vw - 24px));
  max-height: min(60vh, 340px);
  overflow: auto;
  padding: 6px;
  border: 1px solid var(--dsm-line);
  border-radius: var(--dsm-radius);
  background: var(--dsm-overlay);
  box-shadow: var(--dsm-shadow-pop);
  animation: dsm-pop 150ms ease-out;
}
/* 触发按钮靠右时用这个，菜单改成向左展开，避免顶出右边界。 */
.dsm-menu--right { left: auto; right: 0; }

/* Portal 版本：菜单挂在 <body> 上，用 position: fixed + 计算出的坐标定位。
   为什么不继续用绝对定位：header 有 backdrop-filter，任何祖先只要带
   overflow/transform/filter 就会把绝对定位的子元素裁在层叠上下文里。
   挂到 body 之后，祖先的 clip 与 stacking context 全部不再参与，只剩一个
   全局 z-index 需要自己管好。 */
.dsm-menu--portal {
  position: fixed;
  top: 0;
  left: 0;
  z-index: 1000;
  width: max-content;
  min-width: 220px;
  max-width: min(320px, calc(100vw - 24px));
  max-height: min(60vh, 360px);
  overflow: auto;
  /* 挂到 body 之后不再继承 .dsm-root 的字体/行高，这里显式接回来。 */
  font-family: inherit;
  font-size: 13px;
  line-height: 1.45;
  color: var(--dsm-text);
  text-align: left;
}
.dsm-menu-item {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 7px 10px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--dsm-text);
  font-size: 12.5px;
  text-align: left;
  cursor: pointer;
}
.dsm-menu-item:hover { background: var(--dsm-surface-2); }
.dsm-menu-item[data-active='true'] { color: var(--dsm-accent); font-weight: 600; }
.dsm-menu-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dsm-menu-meta { margin-left: auto; font-size: 11px; color: var(--dsm-text-2); white-space: nowrap; }
.dsm-menu-empty { padding: 10px; font-size: 12px; color: var(--dsm-text-2); }

/* ── Toast ──────────────────────────────────────────────────────────────── */
.dsm-toast {
  position: fixed;
  left: 50%;
  bottom: 24px;
  transform: translateX(-50%);
  z-index: 80;
  max-width: min(560px, calc(100vw - 32px));
  padding: 9px 16px;
  border-radius: 999px;
  font-size: 12.5px;
  font-weight: 500;
  color: #fff;
  background: var(--dsm-ok);
  box-shadow: 0 14px 34px -14px rgba(9, 13, 24, 0.55);
  animation: dsm-rise 180ms ease-out;
}
.dsm-toast--error { background: var(--dsm-danger); }
.dsm-toast--warn { background: var(--dsm-warn); }

/* ── 代码 / 预览 ────────────────────────────────────────────────────────── */
.dsm-code {
  padding: 2px 6px;
  border-radius: 6px;
  background: var(--dsm-surface-2);
  font-family: var(--dsm-font-mono);
  font-size: 11.5px;
}
.dsm-pre {
  margin: 0;
  padding: 12px 14px;
  border: 1px solid var(--dsm-line);
  border-radius: var(--dsm-radius);
  background: var(--dsm-surface-2);
  font-family: var(--dsm-font-mono);
  font-size: 11.5px;
  line-height: 1.7;
  color: var(--dsm-text-2);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.dsm-split { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 14px; align-items: start; }
.dsm-scroll-y { max-height: 420px; overflow: auto; }

/* ── 进度 / 分数条 ──────────────────────────────────────────────────────── */
.dsm-progress {
  position: relative;
  height: 5px;
  border-radius: 99px;
  background: var(--dsm-surface-3);
  overflow: hidden;
}
.dsm-progress > i {
  display: block;
  height: 100%;
  border-radius: 99px;
  background: var(--dsm-progress-tone, var(--dsm-danger));
}

/* ── 加载态 ─────────────────────────────────────────────────────────────── */
.dsm-loading { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 12px; min-height: 460px; }
.dsm-spinner {
  width: 26px;
  height: 26px;
  border-radius: 99px;
  border: 2px solid var(--dsm-line-strong);
  border-top-color: var(--dsm-accent);
  animation: dsm-spin 760ms linear infinite;
}
.dsm-loading-text { font-size: 12.5px; color: var(--dsm-text); }
.dsm-loading-detail { font-size: 11.5px; color: var(--dsm-text-2); max-width: 420px; text-align: center; overflow-wrap: anywhere; }

/* ── 响应式 ─────────────────────────────────────────────────────────────── */
.dsm-nav-inline { display: none; }
@media (max-width: 720px) {
  .dsm-sidebar { display: none; }
  .dsm-nav-inline {
    display: flex;
    gap: 6px;
    overflow-x: auto;
    padding: 0 18px 10px;
    border-bottom: 1px solid var(--dsm-line);
  }
  .dsm-page { padding-bottom: 12px; }
  .dsm-split { grid-template-columns: minmax(0, 1fr); }
  .dsm-form-grid { grid-template-columns: minmax(0, 1fr); }
  .dsm-content { padding: 14px 14px 26px; }
}
`
