/**
 * dsh-shared-memories — 将注入的系统提示：人格原稿与记忆规则卡片
 * 由 styles.ts 按原顺序拼接回 CONSOLE_CSS；仅搬运，不改动任何 CSS 字节。
 */

export const PROMPT_CARDS_CSS = `/* ── 将注入的系统提示：人格原稿 + 记忆规则卡片 ───────────────────────
   右侧是一张「文档」而不是一堆框：人格原稿用常规材质 + 阅读版式承载，
   规则卡片纵向排在下面，一个加号就能添一张。 */
.dsm-split--inject {
  grid-template-columns: minmax(0, 0.84fr) minmax(0, 1.16fr);
  gap: 28px;
  align-items: start;
}
.dsm-inject {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}
.dsm-inject-head {
  display: flex;
  align-items: baseline;
  gap: 8px;
  padding: 0 2px;
}
.dsm-inject-title {
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.01em;
  color: var(--dsm-text-2);
}
.dsm-sheet {
  position: relative;
  border-radius: 16px;
  border: 1px solid color-mix(in srgb, var(--dsm-line-strong) 42%, var(--dsm-line));
  background: var(--dsm-sheet);
  -webkit-backdrop-filter: blur(26px) saturate(1.6);
  backdrop-filter: blur(26px) saturate(1.6);
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.04), 0 18px 40px -32px rgba(0, 0, 0, 0.4);
  overflow: hidden;
}
.dsm-sheet-head {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 13px 18px 11px;
  border-bottom: 1px solid var(--dsm-hairline, var(--dsm-line));
}
.dsm-sheet-title {
  font-size: 13px;
  font-weight: 650;
  letter-spacing: -0.005em;
  color: var(--dsm-text);
  white-space: nowrap;
}
.dsm-sheet-note {
  font-size: 11.5px;
  color: var(--dsm-text-2);
  white-space: nowrap;
}
.dsm-prompt-body {
  padding: 16px 18px 18px;
  max-height: 372px;
  overflow-y: auto;
  overscroll-behavior: contain;
}
.dsm-sheet--persona::after {
  content: '';
  position: absolute;
  left: 1px;
  right: 1px;
  bottom: 1px;
  height: 30px;
  border-radius: 0 0 15px 15px;
  background: linear-gradient(to bottom, transparent, var(--dsm-sheet) 78%);
  pointer-events: none;
}
.dsm-doc {
  font-size: 13px;
  line-height: 1.72;
  color: var(--dsm-text);
  letter-spacing: 0.002em;
}
.dsm-doc-title {
  margin: 0 0 8px;
  font-size: 15px;
  line-height: 1.4;
  font-weight: 650;
  letter-spacing: -0.01em;
  color: var(--dsm-text);
}
.dsm-doc-lead {
  margin: 0 0 12px;
  font-size: 12.5px;
  line-height: 1.62;
  color: var(--dsm-text-2);
}
.dsm-doc-list {
  display: flex;
  flex-direction: column;
  gap: 7px;
  margin: 0;
  padding: 0;
  list-style: none;
}
.dsm-doc-list > li {
  position: relative;
  margin: 0;
  padding-left: 15px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.dsm-doc-list > li::before {
  content: '';
  position: absolute;
  left: 3px;
  top: 0.76em;
  width: 4px;
  height: 4px;
  border-radius: 50%;
  background: color-mix(in srgb, var(--dsm-text-2) 75%, transparent);
}
.dsm-doc strong {
  font-weight: 620;
  color: var(--dsm-text);
}

.dsm-inject-rules {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 2px;
}
.dsm-rules-head {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 28px;
  padding: 0 2px;
}
.dsm-rules-count {
  padding: 1px 7px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--dsm-text-2) 10%, transparent);
  color: var(--dsm-text-2);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}
.dsm-add-btn {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 26px;
  padding: 0 9px;
  border: none;
  border-radius: 8px;
  background: transparent;
  color: var(--dsm-accent);
  font-size: 12px;
  font-weight: 550;
  cursor: pointer;
  transition: background 140ms ease;
}
.dsm-add-btn:hover:not(:disabled) {
  background: color-mix(in srgb, var(--dsm-accent) 12%, transparent);
}
.dsm-add-btn:disabled {
  opacity: 0.45;
  cursor: default;
}
.dsm-rules-empty {
  display: flex;
  align-items: center;
  gap: 12px;
  width: 100%;
  padding: 14px 16px;
  border-radius: 16px;
  border: 1px solid color-mix(in srgb, var(--dsm-line-strong) 42%, var(--dsm-line));
  background: var(--dsm-sheet);
  -webkit-backdrop-filter: blur(26px) saturate(1.6);
  backdrop-filter: blur(26px) saturate(1.6);
  text-align: left;
  cursor: pointer;
  transition: border-color 140ms ease, background 140ms ease;
}
.dsm-rules-empty:hover:not(:disabled) {
  border-color: color-mix(in srgb, var(--dsm-accent) 48%, var(--dsm-line-strong));
  background: color-mix(in srgb, var(--dsm-accent) 5%, var(--dsm-sheet));
}
.dsm-rules-empty:disabled { opacity: 0.6; cursor: default; }
.dsm-rules-empty-plus {
  flex: none;
  display: grid;
  place-items: center;
  width: 30px;
  height: 30px;
  border-radius: 50%;
  background: color-mix(in srgb, var(--dsm-accent) 13%, transparent);
  color: var(--dsm-accent);
  font-size: 17px;
  font-weight: 400;
  line-height: 1;
}
.dsm-rules-empty-text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.dsm-rules-empty-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--dsm-text);
}
.dsm-rule-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.dsm-rule-card { padding: 14px 16px 10px; }
.dsm-rule-card-body {
  display: flex;
  align-items: flex-start;
  gap: 10px;
}
.dsm-rule-index {
  flex: none;
  display: grid;
  place-items: center;
  width: 20px;
  height: 20px;
  margin-top: 1px;
  border-radius: 50%;
  background: color-mix(in srgb, var(--dsm-accent) 14%, transparent);
  color: var(--dsm-accent);
  font-size: 11px;
  font-weight: 650;
  font-variant-numeric: tabular-nums;
  line-height: 1;
}
.dsm-rule-text {
  margin: 0;
  min-width: 0;
  font-size: 13px;
  line-height: 1.68;
  color: var(--dsm-text);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.dsm-rule-card-foot {
  display: flex;
  align-items: center;
  gap: 4px;
  margin-top: 10px;
  padding-top: 8px;
  border-top: 1px solid var(--dsm-hairline, var(--dsm-line));
}
.dsm-link-btn {
  height: 24px;
  padding: 0 7px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--dsm-accent);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  transition: background 140ms ease;
}
.dsm-link-btn:hover:not(:disabled) {
  background: color-mix(in srgb, var(--dsm-accent) 10%, transparent);
}
.dsm-link-btn--subtle { color: var(--dsm-text-2); }
.dsm-link-btn--subtle:hover:not(:disabled) {
  background: color-mix(in srgb, var(--dsm-text-2) 10%, transparent);
  color: var(--dsm-text);
}
.dsm-link-btn:disabled { opacity: 0.45; cursor: default; }
.dsm-add-btn:focus-visible,
.dsm-rules-empty:focus-visible,
.dsm-link-btn:focus-visible {
  outline: none;
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--dsm-accent) 24%, transparent);
}
@media (max-width: 860px) {
  .dsm-split--inject {
    grid-template-columns: minmax(0, 1fr);
    gap: 18px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .dsm-add-btn,
  .dsm-rules-empty,
  .dsm-link-btn {
    transition: none;
  }
}
.dsm-textarea {
  height: auto;
  min-height: 96px;
  padding: 8px 10px;
  line-height: 1.6;
  resize: vertical;
}
.dsm-card-pick-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: 220px;
  overflow-y: auto;
}
.dsm-card-pick-item {
  display: flex;
  gap: 8px;
  align-items: baseline;
  text-align: left;
  font: inherit;
  font-size: 12px;
  line-height: 1.5;
  padding: 7px 10px;
  border-radius: 8px;
  border: 1px solid var(--dsm-line);
  background: var(--dsm-surface);
  color: var(--dsm-text);
  cursor: pointer;
}
.dsm-card-pick-item:hover:not(:disabled) {
  border-color: var(--dsm-accent);
  background: color-mix(in srgb, var(--dsm-accent) 6%, var(--dsm-surface));
}
.dsm-card-pick-item:focus-visible {
  outline: none;
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--dsm-accent) 24%, transparent);
}
.dsm-card-pick-kind {
  flex: none;
  font-size: 10.5px;
  color: var(--dsm-text-2);
  border: 1px solid var(--dsm-line);
  border-radius: 999px;
  padding: 0 6px;
}
`
