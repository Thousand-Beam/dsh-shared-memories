/**
 * dsh-shared-memories — 独立「技能」页样式
 * 克制的材质 + 清晰的层级：标题区用排版撑开，能力卡片用常规材质，开关/状态只用语义色。
 * 全部颜色走 --dsm-* 令牌，浅色、深色、壁纸玻璃主题自动适配。
 */

export const SKILLS_PAGE_CSS = `
/* ── 技能页：版心与标题区 ─────────────────────────────────────────────── */
.dsm-skills-page {
  width: 100%;
  max-width: 1040px;
  margin: 0 auto;
  gap: 18px;
}

.dsm-skills-hero {
  position: relative;
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 28px;
  padding: 10px 6px 6px;
}
.dsm-skills-hero::before {
  content: '';
  position: absolute;
  z-index: 0;
  right: -10px;
  top: -34px;
  width: 320px;
  height: 190px;
  border-radius: 999px;
  background: radial-gradient(closest-side, color-mix(in srgb, var(--dsm-accent) 16%, transparent), transparent 72%);
  filter: blur(6px);
  pointer-events: none;
}
.dsm-skills-hero-copy { position: relative; z-index: 1; min-width: 0; }
.dsm-skills-eyebrow {
  display: inline-block;
  margin-bottom: 8px;
  font-size: 10.5px;
  font-weight: 680;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--dsm-accent);
}
.dsm-skills-title {
  margin: 0;
  font-size: 34px;
  line-height: 1.08;
  font-weight: 700;
  letter-spacing: -0.03em;
  color: var(--dsm-text);
}
.dsm-skills-lead {
  max-width: 56ch;
  margin: 10px 0 0;
  font-size: 13px;
  line-height: 1.68;
  color: var(--dsm-text-2);
}

.dsm-skills-hero-side {
  position: relative;
  z-index: 1;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: 12px;
  flex: none;
}

.dsm-skills-metrics {
  display: flex;
  align-items: stretch;
  border: 1px solid color-mix(in srgb, var(--dsm-line-strong) 42%, var(--dsm-line));
  border-radius: 16px;
  background: color-mix(in srgb, var(--dsm-sheet) 88%, transparent);
  -webkit-backdrop-filter: blur(22px) saturate(1.5);
  backdrop-filter: blur(22px) saturate(1.5);
  box-shadow: var(--dsm-shadow-1);
  overflow: hidden;
}
.dsm-skills-metric {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 1px;
  min-width: 68px;
  padding: 9px 16px 8px;
}
.dsm-skills-metric + .dsm-skills-metric {
  border-left: 1px solid var(--dsm-line);
}
.dsm-skills-metric-value {
  font-size: 19px;
  line-height: 1.15;
  font-weight: 680;
  letter-spacing: -0.02em;
  font-variant-numeric: tabular-nums;
  color: var(--dsm-text);
}
.dsm-skills-metric-label {
  font-size: 10.5px;
  line-height: 1.3;
  font-weight: 520;
  color: var(--dsm-text-2);
  white-space: nowrap;
}

.dsm-skills-add {
  height: 36px;
  padding: 0 16px;
  border-radius: 12px;
  font-size: 13px;
  font-weight: 600;
  letter-spacing: -0.005em;
  gap: 4px;
  box-shadow: 0 10px 22px -14px color-mix(in srgb, var(--dsm-accent) 80%, transparent);
  transition: transform 140ms ease, filter 140ms ease, box-shadow 140ms ease;
}
.dsm-skills-add:hover:not(:disabled) {
  background: var(--dsm-accent);
  filter: brightness(1.06);
  transform: translateY(-1px);
  box-shadow: 0 14px 26px -14px color-mix(in srgb, var(--dsm-accent) 85%, transparent);
}
.dsm-skills-add:active:not(:disabled) { transform: translateY(0); }
.dsm-skills-add span[aria-hidden='true'] {
  font-size: 15px;
  line-height: 1;
  font-weight: 500;
  opacity: 0.92;
}

/* ── 连接状态条 ───────────────────────────────────────────────────────── */
.dsm-skills-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 0 6px;
  margin-top: -4px;
}
.dsm-skills-connection {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  font-weight: 540;
  color: var(--dsm-text-2);
  min-width: 0;
}
.dsm-skills-pulse {
  flex: none;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--dsm-idle);
  transition: background 200ms ease, box-shadow 200ms ease;
}
.dsm-skills-connection[data-on='true'] .dsm-skills-pulse {
  background: var(--dsm-ok);
  box-shadow: 0 0 0 3.5px color-mix(in srgb, var(--dsm-ok) 16%, transparent);
  animation: dsm-skills-breathe 2.8s ease-in-out infinite;
}
@keyframes dsm-skills-breathe {
  0%, 100% { box-shadow: 0 0 0 3px color-mix(in srgb, var(--dsm-ok) 15%, transparent); }
  50% { box-shadow: 0 0 0 5px color-mix(in srgb, var(--dsm-ok) 8%, transparent); }
}

/* ── 能力卡片 ─────────────────────────────────────────────────────────── */
.dsm-skills-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(340px, 1fr));
  gap: 14px;
  align-items: stretch;
}

.dsm-skills-card {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-height: 188px;
  padding: 18px 18px 12px;
  border-radius: 20px;
  background:
    linear-gradient(180deg, color-mix(in srgb, var(--dsm-surface) 30%, transparent), transparent 46%),
    var(--dsm-sheet);
  transition: transform 180ms cubic-bezier(0.32, 0.72, 0, 1), border-color 180ms ease, box-shadow 180ms ease;
}
.dsm-skills-card:hover {
  transform: translateY(-1px);
  border-color: color-mix(in srgb, var(--dsm-accent) 26%, var(--dsm-line));
  box-shadow: 0 2px 3px rgba(0, 0, 0, 0.04), 0 22px 44px -32px rgba(0, 0, 0, 0.46);
}
.dsm-skills-card--busy { opacity: 0.8; }
.dsm-skills-card--off { background: color-mix(in srgb, var(--dsm-sheet) 78%, transparent); }
.dsm-skills-card--off .dsm-skills-glyph {
  color: var(--dsm-text-2);
  background: color-mix(in srgb, var(--dsm-text-2) 10%, transparent);
  border-color: color-mix(in srgb, var(--dsm-text-2) 16%, transparent);
}
.dsm-skills-card--off .dsm-skills-desc { color: color-mix(in srgb, var(--dsm-text-2) 88%, transparent); }

.dsm-skills-card-head {
  display: flex;
  align-items: flex-start;
  gap: 12px;
}
.dsm-skills-glyph {
  flex: none;
  display: grid;
  place-items: center;
  width: 40px;
  height: 40px;
  border-radius: 13px;
  color: var(--dsm-accent);
  background: linear-gradient(145deg, color-mix(in srgb, var(--dsm-accent) 24%, transparent), color-mix(in srgb, var(--dsm-accent) 8%, transparent));
  border: 1px solid color-mix(in srgb, var(--dsm-accent) 18%, transparent);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.22);
  transition: color 180ms ease, background 180ms ease;
}
.dsm-skills-card-id { flex: 1; min-width: 0; }
.dsm-skills-card-title {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 7px;
  min-height: 22px;
}
.dsm-skills-card-title h2 {
  margin: 0;
  font-size: 15px;
  line-height: 1.4;
  font-weight: 660;
  letter-spacing: -0.012em;
  color: var(--dsm-text);
  overflow-wrap: anywhere;
}
.dsm-skills-version {
  display: inline-flex;
  align-items: center;
  height: 19px;
  padding: 0 6px;
  border-radius: 6px;
  background: color-mix(in srgb, var(--dsm-text-2) 10%, transparent);
  font-size: 10px;
  font-weight: 560;
  font-variant-numeric: tabular-nums;
  color: var(--dsm-text-2);
  white-space: nowrap;
}
.dsm-skills-card-tags {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
  margin-top: 6px;
}
.dsm-skills-chip {
  display: inline-flex;
  align-items: center;
  height: 20px;
  padding: 0 8px;
  border-radius: 999px;
  border: 1px solid color-mix(in srgb, var(--dsm-line) 72%, transparent);
  background: color-mix(in srgb, var(--dsm-text-2) 6%, transparent);
  font-size: 10.5px;
  font-weight: 540;
  color: var(--dsm-text-2);
  white-space: nowrap;
}
.dsm-skills-chip--source {
  border-color: color-mix(in srgb, var(--dsm-accent) 20%, transparent);
  background: color-mix(in srgb, var(--dsm-accent) 10%, transparent);
  color: var(--dsm-accent);
  font-weight: 600;
}

.dsm-skills-desc {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.68;
  color: color-mix(in srgb, var(--dsm-text) 78%, var(--dsm-text-2));
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
  overflow-wrap: anywhere;
}

.dsm-skills-card-foot {
  margin-top: auto;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding-top: 11px;
  border-top: 1px solid color-mix(in srgb, var(--dsm-line) 80%, transparent);
}
.dsm-skills-state {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
  font-size: 11.5px;
  font-weight: 520;
  color: var(--dsm-text-2);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.dsm-skills-state-dot {
  flex: none;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--dsm-ok);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--dsm-ok) 12%, transparent);
}
.dsm-skills-card--off .dsm-skills-state-dot {
  background: var(--dsm-idle);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--dsm-idle) 12%, transparent);
}

.dsm-skills-remove {
  flex: none;
  height: 28px;
  padding: 0 9px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--dsm-text-2);
  font-size: 12px;
  font-weight: 540;
  cursor: pointer;
  transition: color 140ms ease, background 140ms ease;
}
.dsm-skills-remove:hover:not(:disabled) {
  color: var(--dsm-danger);
  background: color-mix(in srgb, var(--dsm-danger) 10%, transparent);
}
.dsm-skills-remove:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--dsm-accent) 55%, transparent);
  outline-offset: 1px;
}
.dsm-skills-remove:disabled { opacity: 0.5; cursor: default; }

/* ── iOS 式开关 ───────────────────────────────────────────────────────── */
.dsm-skills-switch {
  position: relative;
  flex: none;
  width: 40px;
  height: 24px;
  margin-top: 1px;
  padding: 0;
  border: 0;
  border-radius: 999px;
  background: color-mix(in srgb, var(--dsm-text-2) 26%, transparent);
  cursor: pointer;
  transition: background 220ms cubic-bezier(0.32, 0.72, 0, 1);
}
.dsm-skills-switch[aria-checked='true'] { background: #34c759; }
.dsm-skills-switch-knob {
  position: absolute;
  top: 2px;
  left: 2px;
  width: 20px;
  height: 20px;
  border-radius: 50%;
  background: #ffffff;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.24), 0 2px 6px rgba(0, 0, 0, 0.14);
  transition: transform 220ms cubic-bezier(0.32, 0.72, 0, 1);
}
.dsm-skills-switch[aria-checked='true'] .dsm-skills-switch-knob { transform: translateX(16px); }
.dsm-skills-switch:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--dsm-accent) 60%, transparent);
  outline-offset: 2px;
}
.dsm-skills-switch:disabled { opacity: 0.55; cursor: default; }

/* ── 添加卡片瓦片 ─────────────────────────────────────────────────────── */
.dsm-skills-add-tile {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 12px;
  min-height: 188px;
  padding: 18px;
  border-radius: 20px;
  border: 1px dashed color-mix(in srgb, var(--dsm-line-strong) 70%, transparent);
  background: color-mix(in srgb, var(--dsm-surface) 18%, transparent);
  color: var(--dsm-text-2);
  text-align: left;
  cursor: pointer;
  transition: border-color 160ms ease, background 160ms ease, transform 160ms ease;
}
.dsm-skills-add-tile:hover:not(:disabled) {
  border-color: color-mix(in srgb, var(--dsm-accent) 52%, transparent);
  background: color-mix(in srgb, var(--dsm-accent) 6%, transparent);
  transform: translateY(-1px);
}
.dsm-skills-add-tile:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--dsm-accent) 55%, transparent);
  outline-offset: 2px;
}
.dsm-skills-add-tile:disabled { opacity: 0.5; cursor: default; }
.dsm-skills-add-plus {
  flex: none;
  display: grid;
  place-items: center;
  width: 36px;
  height: 36px;
  border-radius: 50%;
  color: var(--dsm-accent);
  background: color-mix(in srgb, var(--dsm-accent) 11%, transparent);
  border: 1px solid color-mix(in srgb, var(--dsm-accent) 24%, transparent);
  font-size: 21px;
  font-weight: 300;
  line-height: 1;
}
.dsm-skills-add-copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.dsm-skills-add-copy strong {
  font-size: 13px;
  font-weight: 610;
  letter-spacing: -0.005em;
  color: var(--dsm-text);
  transition: color 160ms ease;
}
.dsm-skills-add-tile:hover:not(:disabled) .dsm-skills-add-copy strong { color: var(--dsm-accent); }
.dsm-skills-add-copy em {
  font-style: normal;
  font-size: 11.5px;
  color: var(--dsm-text-2);
}

/* ── 空态 / 错误态 / 提示 ─────────────────────────────────────────────── */
.dsm-skills-empty,
.dsm-skills-state-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 44px 28px 38px;
  border-radius: 22px;
  text-align: center;
}
.dsm-skills-empty {
  background:
    radial-gradient(120% 110% at 50% 0%, color-mix(in srgb, var(--dsm-accent) 9%, transparent), transparent 56%),
    var(--dsm-sheet);
}
.dsm-skills-empty-glyph,
.dsm-skills-state-glyph {
  display: grid;
  place-items: center;
  width: 54px;
  height: 54px;
  margin-bottom: 6px;
  border-radius: 17px;
  color: var(--dsm-accent);
  background: color-mix(in srgb, var(--dsm-accent) 12%, transparent);
  border: 1px solid color-mix(in srgb, var(--dsm-accent) 20%, transparent);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.2);
}
.dsm-skills-state-glyph {
  color: var(--dsm-warn);
  background: color-mix(in srgb, var(--dsm-warn) 12%, transparent);
  border-color: color-mix(in srgb, var(--dsm-warn) 22%, transparent);
  font-size: 22px;
  font-weight: 650;
}
.dsm-skills-empty h2,
.dsm-skills-state-card h2 {
  margin: 0;
  font-size: 17px;
  line-height: 1.4;
  font-weight: 660;
  letter-spacing: -0.015em;
  color: var(--dsm-text);
}
.dsm-skills-empty p,
.dsm-skills-state-card p {
  max-width: 46ch;
  margin: 0;
  font-size: 12.5px;
  line-height: 1.68;
  color: var(--dsm-text-2);
}
.dsm-skills-empty .dsm-btn--primary,
.dsm-skills-state-card .dsm-btn {
  margin-top: 8px;
  height: 34px;
  padding: 0 15px;
  border-radius: 11px;
  font-weight: 580;
}
.dsm-skills-empty-hint {
  font-size: 11px;
  color: color-mix(in srgb, var(--dsm-text-2) 86%, transparent);
}
.dsm-skills-notice {
  padding: 12px 16px;
  border-radius: 14px;
  border-color: color-mix(in srgb, var(--dsm-warn) 30%, var(--dsm-line));
  background: color-mix(in srgb, var(--dsm-warn) 7%, var(--dsm-sheet));
  font-size: 12.5px;
  line-height: 1.65;
  color: var(--dsm-text-2);
}

/* ── 骨架 ─────────────────────────────────────────────────────────────── */
.dsm-skills-skeleton {
  display: flex;
  flex-direction: column;
  gap: 11px;
  min-height: 188px;
  padding: 18px 18px 16px;
  border-radius: 20px;
}
.dsm-skills-skeleton-head {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-bottom: 2px;
}
.dsm-skills-skeleton-copy {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

/* ── 添加技能弹层 ─────────────────────────────────────────────────────── */
.dsm-skill-pick-lead {
  margin: 0 0 12px;
  font-size: 12.5px;
  line-height: 1.68;
  color: var(--dsm-text-2);
}
.dsm-skill-pick-search {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 10px;
  color: var(--dsm-text-2);
}
.dsm-skill-pick-search > svg { flex: none; opacity: 0.65; }
.dsm-skill-pick-search .dsm-skill-pick-input { flex: 1; min-width: 0; }
.dsm-skill-pick-search .dsm-caption { flex: none; white-space: nowrap; }

.dsm-skill-pick-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-height: 360px;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 2px;
  margin: -2px;
}
.dsm-skill-pick-item {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  width: 100%;
  padding: 12px 13px;
  border-radius: 14px;
  border: 1px solid color-mix(in srgb, var(--dsm-line-strong) 32%, var(--dsm-line));
  background: color-mix(in srgb, var(--dsm-surface) 62%, transparent);
  color: var(--dsm-text);
  text-align: left;
  cursor: pointer;
  transition: border-color 140ms ease, background 140ms ease;
}
.dsm-skill-pick-item:hover:not(:disabled) {
  border-color: color-mix(in srgb, var(--dsm-accent) 40%, transparent);
  background: color-mix(in srgb, var(--dsm-accent) 5%, var(--dsm-surface));
}
.dsm-skill-pick-item:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--dsm-accent) 55%, transparent);
  outline-offset: 1px;
}
.dsm-skill-pick-item:disabled { opacity: 0.56; cursor: default; }

.dsm-skill-pick-badge {
  flex: none;
  display: inline-flex;
  align-items: center;
  height: 22px;
  margin-top: 1px;
  padding: 0 8px;
  border-radius: 7px;
  background: color-mix(in srgb, var(--dsm-accent) 10%, transparent);
  color: var(--dsm-accent);
  font-size: 10.5px;
  font-weight: 600;
  white-space: nowrap;
}
.dsm-skill-pick-copy {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.dsm-skill-pick-name {
  font-size: 13px;
  line-height: 1.4;
  font-weight: 620;
  letter-spacing: -0.005em;
  color: var(--dsm-text);
  overflow-wrap: anywhere;
}
.dsm-skill-pick-desc {
  font-size: 11.5px;
  line-height: 1.56;
  color: var(--dsm-text-2);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  overflow-wrap: anywhere;
}
.dsm-skill-pick-action {
  flex: none;
  align-self: center;
  padding: 4px 10px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--dsm-accent) 11%, transparent);
  color: var(--dsm-accent);
  font-size: 11.5px;
  font-weight: 600;
  white-space: nowrap;
}
.dsm-skill-pick-action--added {
  background: transparent;
  color: var(--dsm-text-2);
  font-weight: 500;
}
.dsm-skill-pick-empty {
  margin: 0;
  padding: 22px 14px;
  text-align: center;
  font-size: 12px;
  line-height: 1.65;
  color: var(--dsm-text-2);
}

/* ── 响应式 ───────────────────────────────────────────────────────────── */
@media (max-width: 860px) {
  .dsm-skills-hero {
    flex-direction: column;
    align-items: flex-start;
    gap: 16px;
  }
  .dsm-skills-hero-side {
    width: 100%;
    justify-content: space-between;
  }
}
@media (max-width: 600px) {
  .dsm-skills-title { font-size: 30px; }
  .dsm-skills-hero-side { align-items: stretch; }
  .dsm-skills-metrics { width: 100%; }
  .dsm-skills-metric { flex: 1; min-width: 0; padding-left: 8px; padding-right: 8px; }
  .dsm-skills-add { width: 100%; justify-content: center; }
  .dsm-skills-bar { flex-direction: column; align-items: flex-start; gap: 4px; }
  .dsm-skills-grid { grid-template-columns: minmax(0, 1fr); }
  .dsm-skills-add-tile { min-height: 112px; }
  .dsm-skills-empty, .dsm-skills-state-card { padding: 34px 20px 30px; }
  .dsm-skill-pick-item { gap: 9px; padding: 11px 10px; }
}

@media (prefers-reduced-motion: reduce) {
  .dsm-skills-pulse,
  .dsm-skills-card,
  .dsm-skills-add,
  .dsm-skills-add-tile,
  .dsm-skills-switch,
  .dsm-skills-switch-knob,
  .dsm-skills-remove,
  .dsm-skill-pick-item {
    animation: none !important;
    transition: none !important;
  }
  .dsm-skills-card:hover,
  .dsm-skills-add:hover:not(:disabled),
  .dsm-skills-add-tile:hover:not(:disabled) { transform: none; }
}
`
