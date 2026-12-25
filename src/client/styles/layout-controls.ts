/**
 * dsh-shared-memories — 布局骨架、侧栏主区与通用控件（排版 / 按钮 / 胶囊筛选 / 输入 / 卡片）
 * 由 styles.ts 按原顺序拼接回 CONSOLE_CSS；仅搬运，不改动任何 CSS 字节。
 */

export const LAYOUT_CONTROLS_CSS = `/* ── 骨架 ───────────────────────────────────────────────────────────────── */
.dsm-root {
  display: flex;
  height: 100%;
  min-height: 620px;
  background: var(--dsm-bg);
  color: var(--dsm-text);
  font-size: 14px;
  line-height: 1.55;
  font-family: inherit;
  -webkit-font-smoothing: antialiased;
  overflow: hidden;
}
.dsm-root *,
.dsm-root *::before,
.dsm-root *::after { box-sizing: border-box; }
/* :where() 让重置保持零特异性，组件自己的颜色（如 .dsm-btn--primary 的字色）才能赢。 */
.dsm-root :where(button, input, select, textarea) { font: inherit; color: inherit; }
.dsm-root p, .dsm-root h1, .dsm-root h2, .dsm-root h3, .dsm-root h4 { margin: 0; }
.dsm-root ul, .dsm-root ol { margin: 0; padding: 0; list-style: none; }

/* ── 侧栏 ───────────────────────────────────────────────────────────────── */
.dsm-sidebar {
  width: 214px;
  flex: 0 0 214px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 16px 12px 14px;
  border-right: 1px solid var(--dsm-line);
  background: var(--dsm-sidebar);
  backdrop-filter: blur(12px);
}
.dsm-brand { padding: 2px 8px 12px; }
.dsm-brand-title {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 14px;
  font-weight: 650;
  letter-spacing: 0.2px;
}
.dsm-brand-sub {
  margin-top: 3px;
  font-size: 11.5px;
  color: var(--dsm-text-2);
}
.dsm-brand-mark {
  display: grid;
  place-items: center;
  width: 24px;
  height: 24px;
  border-radius: 8px;
  background: color-mix(in srgb, var(--dsm-accent) 16%, transparent);
  color: var(--dsm-accent);
}

.dsm-nav {
  display: flex;
  align-items: center;
  gap: 9px;
  width: 100%;
  padding: 8px 10px;
  border: 1px solid transparent;
  border-radius: var(--dsm-radius-sm);
  background: transparent;
  color: var(--dsm-text-2);
  text-align: left;
  cursor: pointer;
  transition: background 140ms ease, color 140ms ease, border-color 140ms ease;
}
.dsm-nav:hover { background: var(--dsm-surface-2); color: var(--dsm-text); }
.dsm-nav[data-active='true'] {
  background: color-mix(in srgb, var(--dsm-accent) 12%, transparent);
  border-color: color-mix(in srgb, var(--dsm-accent) 26%, transparent);
  color: var(--dsm-accent);
  font-weight: 600;
}
.dsm-nav-icon { display: grid; place-items: center; width: 18px; height: 18px; flex: 0 0 18px; opacity: 0.9; }
.dsm-nav-text { min-width: 0; }
.dsm-nav-hint {
  display: block;
  font-size: 11px;
  font-weight: 400;
  color: var(--dsm-text-2);
  opacity: 0.85;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dsm-sidebar-foot {
  margin-top: auto;
  padding: 10px 8px 0;
  border-top: 1px solid var(--dsm-line);
  font-size: 11px;
  line-height: 1.7;
  color: var(--dsm-text-2);
}

/* ── 主区 ───────────────────────────────────────────────────────────────── */
.dsm-main { display: flex; flex-direction: column; min-width: 0; flex: 1 1 auto; }
/* 注意 position/z-index：header 用了 backdrop-filter，它自己会形成一个
   层叠上下文；不显式抬高层级的话，DOM 里排在后面的 .dsm-content 会整块
   盖在 header 之上——下拉菜单就会"钻"到卡片下面去。 */
.dsm-header {
  position: relative;
  z-index: 40;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  padding: 12px 18px;
  border-bottom: 1px solid var(--dsm-line);
  background: color-mix(in srgb, var(--dsm-surface) 78%, transparent);
  backdrop-filter: blur(10px);
}
.dsm-content {
  flex: 1 1 auto;
  min-height: 0;
  overflow: auto;
  padding: 18px 20px 30px;
  scrollbar-width: thin;
}
.dsm-content::-webkit-scrollbar { width: 9px; height: 9px; }
.dsm-content::-webkit-scrollbar-thumb {
  background: var(--dsm-line-strong);
  border-radius: 99px;
  border: 2px solid transparent;
  background-clip: content-box;
}
.dsm-page { max-width: 880px; margin: 0 auto; display: flex; flex-direction: column; gap: 14px; }

/* ── 排版/通用 ──────────────────────────────────────────────────────────── */
.dsm-h1 { font-size: 17px; font-weight: 650; letter-spacing: 0.2px; }
.dsm-h2 { font-size: 14.5px; font-weight: 620; }
.dsm-h3 { font-size: 13px; font-weight: 600; }
.dsm-caption { font-size: 11.5px; color: var(--dsm-text-2); }
.dsm-muted { color: var(--dsm-text-2); }
.dsm-mono { font-family: var(--dsm-font-mono); font-size: 11.5px; letter-spacing: -0.1px; }
.dsm-num { font-variant-numeric: tabular-nums; }
.dsm-row { display: flex; align-items: center; gap: 8px; }
.dsm-row--wrap { flex-wrap: wrap; }
.dsm-row--between { justify-content: space-between; }
.dsm-col { display: flex; flex-direction: column; gap: 4px; }
.dsm-stack { display: flex; flex-direction: column; gap: 10px; }
.dsm-spacer { flex: 1 1 auto; }
.dsm-divider { height: 1px; background: var(--dsm-line); border: 0; margin: 4px 0; }
.dsm-truncate { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

/* ── 按钮 ───────────────────────────────────────────────────────────────── */
.dsm-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 32px;
  padding: 0 12px;
  border: 1px solid var(--dsm-line);
  border-radius: var(--dsm-radius-sm);
  background: var(--dsm-surface);
  color: var(--dsm-text);
  font-size: 12.5px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  transition: background 140ms ease, border-color 140ms ease, transform 80ms ease, box-shadow 140ms ease;
}
.dsm-btn:hover { border-color: var(--dsm-line-strong); box-shadow: var(--dsm-shadow-1); }
.dsm-btn:active { transform: translateY(0.5px); }
.dsm-btn:focus-visible { outline: 2px solid color-mix(in srgb, var(--dsm-accent) 55%, transparent); outline-offset: 1px; }
.dsm-btn:disabled { opacity: 0.45; cursor: not-allowed; box-shadow: none; }
.dsm-btn--primary {
  background: var(--dsm-accent);
  border-color: transparent;
  color: var(--dsw-alias-label-primary-foreground, var(--dsm-accent-ink, #fff));
}
.dsm-btn--primary:hover { filter: brightness(1.06); }
.dsm-btn--ghost { background: transparent; border-color: transparent; color: var(--dsm-text-2); }
.dsm-btn--ghost:hover { background: var(--dsm-surface-2); color: var(--dsm-text); }
.dsm-btn--danger { color: var(--dsm-danger); border-color: color-mix(in srgb, var(--dsm-danger) 35%, transparent); }
.dsm-btn--danger:hover { background: color-mix(in srgb, var(--dsm-danger) 10%, transparent); }
.dsm-btn--sm { height: 27px; padding: 0 9px; font-size: 11.5px; border-radius: 8px; }
.dsm-btn--block { width: 100%; }

/* ── 胶囊筛选 ───────────────────────────────────────────────────────────── */
.dsm-filter-block { display: flex; flex-direction: column; gap: 6px; }
.dsm-filter-label {
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.6px;
  color: var(--dsm-text-2);
}
.dsm-pill-row { display: flex; flex-wrap: wrap; gap: 6px; }
.dsm-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 28px;
  padding: 0 12px;
  border: 1px solid var(--dsm-line);
  border-radius: 999px;
  background: var(--dsm-surface);
  color: var(--dsm-text-2);
  font-size: 12px;
  cursor: pointer;
  transition: all 140ms ease;
}
.dsm-pill:hover { border-color: var(--dsm-line-strong); color: var(--dsm-text); }
.dsm-pill[data-active='true'] {
  background: var(--dsm-accent);
  border-color: transparent;
  color: #fff;
  font-weight: 550;
  box-shadow: 0 1px 2px rgba(16, 24, 40, 0.16);
}
.dsm-pill[data-active='true'] .dsm-pill-dot { background: #fff; }
.dsm-pill-dot { width: 6px; height: 6px; border-radius: 99px; background: currentColor; opacity: 0.5; }
.dsm-pill--quiet { border-style: dashed; }

/* ── 输入 ───────────────────────────────────────────────────────────────── */
.dsm-input {
  width: 100%;
  height: 34px;
  padding: 0 12px;
  border: 1px solid var(--dsm-line);
  border-radius: var(--dsm-radius-sm);
  background: var(--dsm-surface);
  color: var(--dsm-text);
  font-size: 13px;
  outline: none;
  transition: border-color 140ms ease, box-shadow 140ms ease;
}
.dsm-input::placeholder { color: var(--dsm-text-2); opacity: 0.75; }
.dsm-input:focus {
  border-color: color-mix(in srgb, var(--dsm-accent) 60%, transparent);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--dsm-accent) 16%, transparent);
}
.dsm-input--sm { height: 30px; font-size: 12.5px; }
.dsm-search { position: relative; flex: 1 1 220px; min-width: 180px; }
.dsm-search .dsm-input { padding-left: 32px; }
.dsm-search-icon {
  position: absolute;
  left: 10px;
  top: 50%;
  transform: translateY(-50%);
  color: var(--dsm-text-2);
  pointer-events: none;
  display: grid;
  place-items: center;
}
.dsm-range { accent-color: var(--dsm-accent); height: 18px; cursor: pointer; }
.dsm-field { display: flex; flex-direction: column; gap: 5px; }
.dsm-field-label { font-size: 11.5px; color: var(--dsm-text-2); }
.dsm-form-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }

/* ── 卡片 ───────────────────────────────────────────────────────────────── */
.dsm-card {
  position: relative;
  padding: 14px 16px;
  border: 1px solid var(--dsm-line);
  border-radius: var(--dsm-radius-lg);
  background: var(--dsm-surface);
  box-shadow: var(--dsm-shadow-1);
  transition: box-shadow 160ms ease, border-color 160ms ease, transform 160ms ease;
}
.dsm-card:hover { box-shadow: var(--dsm-shadow-2); border-color: var(--dsm-line-strong); }
.dsm-card--flat { box-shadow: none; }
.dsm-card--accent { border-color: color-mix(in srgb, var(--dsm-accent) 34%, transparent); }
.dsm-card-head { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
.dsm-card-title { font-size: 13px; font-weight: 600; }
.dsm-card-body {
  margin-top: 10px;
  font-size: 13.5px;
  line-height: 1.75;
  color: var(--dsm-text);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.dsm-card-foot {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  margin-top: 12px;
  padding-top: 10px;
  border-top: 1px dashed var(--dsm-line);
  font-size: 11.5px;
  color: var(--dsm-text-2);
}
`
