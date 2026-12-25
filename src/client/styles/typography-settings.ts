/**
 * dsh-shared-memories — 头像、排版层级与设置页
 * 由 styles.ts 按原顺序拼接回 CONSOLE_CSS；仅搬运，不改动任何 CSS 字节。
 */

export const TYPOGRAPHY_SETTINGS_CSS = `/* ── 头像 ─────────────────────────────────────────────────────────────── */
.dsm-avatar {
  width: 26px;
  height: 26px;
  border-radius: 50%;
  display: grid;
  place-items: center;
  font-size: 11.5px;
  font-weight: 600;
  background: color-mix(in srgb, var(--dsm-accent) 16%, transparent);
  color: var(--dsm-accent);
}

/* ── 排版层级 ─────────────────────────────────────────────────────────── */
.dsm-h1 { font-size: 19px; font-weight: 650; letter-spacing: -0.02em; }
.dsm-h2 { font-size: 14.5px; font-weight: 620; letter-spacing: -0.01em; }
.dsm-h3 { font-size: 12.5px; font-weight: 600; }
.dsm-caption { font-size: 11.5px; color: var(--dsm-text-2); }
.dsm-pre { font-size: 11.5px; line-height: 1.55; }
.dsm-quote {
  border-left: 2px solid color-mix(in srgb, var(--dsm-accent) 45%, transparent);
  padding-left: 10px;
  color: var(--dsm-text-2);
}

@media (prefers-reduced-motion: reduce) {
  .dsm-root *,
  .dsm-root *::before,
  .dsm-root *::after {
    animation-duration: 0.001ms !important;
    animation-iteration-count: 1 !important;
    transition-duration: 0.001ms !important;
  }
}

/* ── 设置页 ─────────────────────────────────────────────────────────────────
 * 一条"标签 + 说明 + 控件"的行，靠通栏 hairline 分隔，不画卡片套卡片。
 * 说明压到 12px、默认值用等宽数字：这三层的字重差就是页面的层次，
 * 不需要再加边框。 */
.dsm-settings {
  display: flex;
  flex-direction: column;
}
.dsm-settings-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 18px;
  padding: 13px 2px;
  border-top: 1px solid var(--dsm-hairline, var(--dsm-line));
}
.dsm-settings-row:first-child {
  border-top: none;
}
.dsm-settings-text {
  min-width: 0;
}
.dsm-settings-label {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  font-weight: 600;
  color: var(--dsm-text);
}
.dsm-settings-hint {
  margin-top: 3px;
  max-width: 46em;
  font-size: 12px;
  line-height: 1.55;
  color: var(--dsm-text-2);
}
.dsm-settings-default {
  margin-top: 3px;
  font-size: 11px;
  color: var(--dsm-text-2);
  font-variant-numeric: tabular-nums;
}
.dsm-settings-control {
  display: flex;
  flex: none;
  align-items: center;
  gap: 8px;
}
.dsm-input--num {
  width: 108px;
  text-align: right;
  font-variant-numeric: tabular-nums;
}
.dsm-btn--sm {
  height: 26px;
  padding: 0 10px;
  font-size: 12px;
}

/* 开关：轨道 38×22、滑块 18，动效走 Apple 的减速曲线（cubic-bezier(.32,.72,0,1)），
 * 不做回弹——回弹在小控件上像是"卡了一下"。 */
.dsm-switch {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  cursor: pointer;
  user-select: none;
}
.dsm-switch input {
  position: absolute;
  width: 0;
  height: 0;
  opacity: 0;
}
.dsm-switch-track {
  position: relative;
  width: 38px;
  height: 22px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--dsm-line-strong) 70%, transparent);
  transition: background 160ms cubic-bezier(0.32, 0.72, 0, 1);
}
.dsm-switch-thumb {
  position: absolute;
  top: 2px;
  left: 2px;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: #fff;
  box-shadow: 0 1px 2px rgba(16, 24, 40, 0.28);
  transition: transform 160ms cubic-bezier(0.32, 0.72, 0, 1);
}
.dsm-switch input:checked + .dsm-switch-track {
  background: var(--dsm-accent);
}
.dsm-switch input:checked + .dsm-switch-track .dsm-switch-thumb {
  transform: translateX(16px);
}
.dsm-switch input:focus-visible + .dsm-switch-track {
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--dsm-accent) 24%, transparent);
}
.dsm-switch-text {
  min-width: 1.2em;
  font-size: 12px;
  color: var(--dsm-text-2);
}
`
