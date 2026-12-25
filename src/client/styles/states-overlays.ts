/**
 * dsh-shared-memories — 状态标签、情感色签、信任度、横幅空态、顶部统计、总览页、时间轴与弹层
 * 由 styles.ts 按原顺序拼接回 CONSOLE_CSS；仅搬运，不改动任何 CSS 字节。
 */

export const STATES_OVERLAYS_CSS = `/* ── 标签 / 状态 ────────────────────────────────────────────────────────── */
.dsm-tag {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 9px;
  border: 1px solid transparent;
  border-radius: 999px;
  background: var(--dsm-surface-2);
  color: var(--dsm-text-2);
  font-size: 11.5px;
  font-weight: 500;
  line-height: 1.6;
  white-space: nowrap;
}
.dsm-tag--accent { background: color-mix(in srgb, var(--dsm-accent) 13%, transparent); color: var(--dsm-accent); }
.dsm-tag--ok { background: color-mix(in srgb, var(--dsm-ok) 13%, transparent); color: var(--dsm-ok); }
.dsm-tag--warn { background: color-mix(in srgb, var(--dsm-warn) 15%, transparent); color: var(--dsm-warn); }
.dsm-tag--danger { background: color-mix(in srgb, var(--dsm-danger) 13%, transparent); color: var(--dsm-danger); }
.dsm-tag--idle { background: var(--dsm-surface-2); color: var(--dsm-text-2); }
.dsm-tag--outline { background: transparent; border-color: var(--dsm-line); }
.dsm-dot { width: 7px; height: 7px; border-radius: 99px; flex: 0 0 7px; background: var(--dsm-idle); }
.dsm-dot--ok { background: var(--dsm-ok); }
.dsm-dot--warn { background: var(--dsm-warn); }
.dsm-dot--danger { background: var(--dsm-danger); }
.dsm-dot--idle { background: var(--dsm-idle); }

/* ── 情感色签 ───────────────────────────────────────────────────────────── */
.dsm-emo {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 10px;
  border: 1px solid transparent;
  border-radius: 999px;
  /* 先给不支持的浏览器一个中性底，再用 color-mix 叠一层 14% 的情感色——
     文字色已经是有色值，底色只是"淡淡地提醒一下是哪一类情绪"。 */
  background: var(--dsm-surface-2);
  background: color-mix(in srgb, var(--dsm-emo, var(--dsm-neutral)) 18%, transparent);
  border-color: color-mix(in srgb, var(--dsm-emo, var(--dsm-neutral)) 34%, transparent);
  color: var(--dsm-emo, var(--dsm-neutral));
  font-size: 11.5px;
  font-weight: 550;
  cursor: pointer;
  transition: filter 140ms ease, box-shadow 140ms ease;
}
.dsm-emo:hover { filter: brightness(0.97); box-shadow: 0 1px 2px rgba(16, 24, 40, 0.1); }
.dsm-emo::before {
  content: '';
  width: 6px;
  height: 6px;
  border-radius: 99px;
  background: currentColor;
  opacity: 0.9;
}
.dsm-emo--dashed { border-style: dashed; border-color: var(--dsm-line-strong); color: var(--dsm-text-2); }
.dsm-emo--joy { --dsm-emo: var(--dsm-joy); }
.dsm-emo--anxiety { --dsm-emo: var(--dsm-anxiety); }
.dsm-emo--frustration { --dsm-emo: var(--dsm-frustration); }
.dsm-emo--pride { --dsm-emo: var(--dsm-pride); }
.dsm-emo--curiosity { --dsm-emo: var(--dsm-curiosity); }
.dsm-emo--anger { --dsm-emo: var(--dsm-anger); }
.dsm-emo--sadness { --dsm-emo: var(--dsm-sadness); }
.dsm-emo--neutral { --dsm-emo: var(--dsm-neutral); }

/* ── 信任度 ─────────────────────────────────────────────────────────────── */
.dsm-trust { display: inline-flex; align-items: center; gap: 6px; }
.dsm-trust-track {
  width: 68px;
  height: 4px;
  border-radius: 99px;
  background: var(--dsm-surface-3);
  overflow: hidden;
}
.dsm-trust-fill {
  display: block;
  height: 100%;
  border-radius: 99px;
  background: var(--dsm-trust-tone, var(--dsm-accent));
  transition: width 220ms ease;
}
.dsm-trust[data-tone='ok'] { --dsm-trust-tone: var(--dsm-ok); }
.dsm-trust[data-tone='mid'] { --dsm-trust-tone: var(--dsm-accent); }
.dsm-trust[data-tone='low'] { --dsm-trust-tone: var(--dsm-warn); }

/* ── 横幅 / 空态 / 骨架 ─────────────────────────────────────────────────── */
.dsm-banner {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 11px 18px;
  border-bottom: 1px solid var(--dsm-line);
  background: color-mix(in srgb, var(--dsm-warn) 10%, var(--dsm-surface));
  color: var(--dsm-warn);
  font-size: 12.5px;
}
.dsm-banner--danger { background: color-mix(in srgb, var(--dsm-danger) 10%, var(--dsm-surface)); color: var(--dsm-danger); }
.dsm-banner-title { font-weight: 600; }
.dsm-banner-hint { margin-top: 2px; color: var(--dsm-text-2); font-size: 11.5px; line-height: 1.65; }
.dsm-banner-detail { margin-top: 4px; font-family: var(--dsm-font-mono); font-size: 11px; color: var(--dsm-text-2); overflow-wrap: anywhere; }

.dsm-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 7px;
  padding: 34px 20px;
  border: 1px dashed var(--dsm-line-strong);
  border-radius: var(--dsm-radius-lg);
  text-align: center;
  background: color-mix(in srgb, var(--dsm-surface) 60%, transparent);
}
.dsm-empty-icon { font-size: 22px; opacity: 0.4; }
.dsm-empty-title { font-size: 13px; font-weight: 600; }
.dsm-empty-hint { max-width: 380px; font-size: 12px; line-height: 1.7; color: var(--dsm-text-2); }

.dsm-skel {
  display: block;
  border-radius: 7px;
  background: linear-gradient(90deg, var(--dsm-surface-2) 25%, var(--dsm-surface-3) 37%, var(--dsm-surface-2) 63%);
  background-size: 400% 100%;
  animation: dsm-shimmer 1.5s ease infinite;
}
.dsm-skel-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 14px 16px;
  border: 1px solid var(--dsm-line);
  border-radius: var(--dsm-radius-lg);
  background: var(--dsm-surface);
}

/* ── 顶部统计 ───────────────────────────────────────────────────────────── */
.dsm-stats { display: flex; flex-wrap: wrap; gap: 8px; }

/* ── 总览页：分布先看，条目后翻 ─────────────────────────────────────────── */
.dsm-overview { display: flex; flex-direction: column; gap: 14px; }
.dsm-overview-stats { display: flex; flex-wrap: wrap; gap: 18px; }
.dsm-overview-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 18px; }
@media (max-width: 720px) { .dsm-overview-grid { grid-template-columns: 1fr; } }
.dsm-overview-col { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.dsm-bar-row {
  display: grid;
  grid-template-columns: 82px 1fr 34px;
  align-items: center;
  gap: 8px;
  padding: 2px 0;
  background: none;
  border: 0;
  cursor: pointer;
  text-align: left;
  color: inherit;
  font: inherit;
}
.dsm-bar-row:hover .dsm-bar-fill { filter: brightness(1.15); }
.dsm-bar-row--active .dsm-bar-label { color: var(--dsm-accent); font-weight: 600; }
.dsm-bar-row--active .dsm-bar-track { box-shadow: inset 0 0 0 1px var(--dsm-accent); }
.dsm-bar-label { font-size: 12px; color: var(--dsm-text-2); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dsm-bar-track { height: 7px; border-radius: 4px; background: var(--dsm-surface-2, rgba(127,127,127,.18)); overflow: hidden; }
.dsm-bar-fill { display: block; height: 100%; border-radius: 4px; background: var(--dsm-accent); }
.dsm-bar-value { font-size: 11.5px; color: var(--dsm-text-2); text-align: right; font-variant-numeric: tabular-nums; }
.dsm-spark { display: flex; align-items: flex-end; gap: 8px; height: 58px; }
.dsm-spark-col { display: flex; flex-direction: column; align-items: center; justify-content: flex-end; gap: 3px; flex: 1; }
.dsm-spark-bar { width: 100%; max-width: 22px; border-radius: 3px 3px 0 0; background: var(--dsm-accent); opacity: .75; }
.dsm-spark-label { font-size: 10px; color: var(--dsm-text-2); white-space: nowrap; }

/* 分组标题与折叠预览 */
.dsm-group-head {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 0;
  background: none;
  border: 0;
  cursor: pointer;
  color: inherit;
  font: inherit;
  text-align: left;
}
.dsm-group-caret { color: var(--dsm-text-2); font-size: 12px; width: 10px; }
.dsm-preview-list { margin: 8px 0 0; padding-left: 18px; display: flex; flex-direction: column; gap: 3px; }
.dsm-preview-list li { font-size: 12px; color: var(--dsm-text-2); line-height: 1.5; }
.dsm-preview-more { list-style: none; margin-left: -18px; opacity: .8; }
.dsm-stat {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 74px;
  padding: 8px 12px;
  border: 1px solid var(--dsm-line);
  border-radius: var(--dsm-radius);
  background: var(--dsm-surface);
}
.dsm-stat-value { font-size: 15px; font-weight: 650; font-variant-numeric: tabular-nums; }
.dsm-stat-label { font-size: 11px; color: var(--dsm-text-2); }

/* ── 时间轴 ─────────────────────────────────────────────────────────────── */
.dsm-timeline { position: relative; padding-left: 24px; }
.dsm-timeline::before {
  content: '';
  position: absolute;
  left: 5px;
  top: 8px;
  bottom: 10px;
  width: 2px;
  border-radius: 99px;
  background: linear-gradient(to bottom, var(--dsm-line-strong), var(--dsm-line) 72%, transparent);
}
.dsm-node { position: relative; margin-bottom: 12px; }
.dsm-node:last-child { margin-bottom: 0; }
.dsm-node::before {
  content: '';
  position: absolute;
  left: -24px;
  top: 17px;
  width: 10px;
  height: 10px;
  border-radius: 99px;
  background: var(--dsm-node-color, var(--dsm-idle));
  box-shadow: 0 0 0 3px var(--dsm-bg);
  transition: transform 140ms ease;
}
.dsm-node[data-latest='true']::before { transform: scale(1.25); }
.dsm-node[data-pinned='true']::before {
  box-shadow: 0 0 0 3px var(--dsm-bg), 0 0 0 4.5px color-mix(in srgb, var(--dsm-node-color, var(--dsm-accent)) 35%, transparent);
}
.dsm-node-card { padding: 12px 14px; }
.dsm-node-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; font-size: 11.5px; color: var(--dsm-text-2); }
.dsm-node-summary { margin-top: 6px; font-size: 12.5px; line-height: 1.65; color: var(--dsm-text); }
.dsm-legend { display: flex; flex-wrap: wrap; gap: 10px; font-size: 11.5px; color: var(--dsm-text-2); }
.dsm-legend-item { display: inline-flex; align-items: center; gap: 5px; }
.dsm-legend-swatch { width: 7px; height: 7px; border-radius: 99px; background: var(--dsm-swatch, var(--dsm-idle)); }

/* ── 弹层 ───────────────────────────────────────────────────────────────── */
.dsm-modal-mask {
  position: fixed;
  inset: 0;
  z-index: 70;
  display: grid;
  place-items: center;
  padding: 16px;
  background: rgba(9, 13, 24, 0.42);
  backdrop-filter: blur(3px);
  animation: dsm-fade 140ms ease-out;
}
.dsm-modal {
  width: min(460px, 100%);
  max-height: 86vh;
  overflow: auto;
  padding: 18px;
  border: 1px solid var(--dsm-line);
  border-radius: var(--dsm-radius-lg);
  background: var(--dsm-overlay);
  box-shadow: var(--dsm-shadow-pop);
  animation: dsm-pop 170ms cubic-bezier(0.2, 0.9, 0.3, 1);
}
.dsm-modal-head { display: flex; align-items: center; gap: 8px; }
.dsm-modal-title { font-size: 14.5px; font-weight: 620; }
.dsm-modal-body { margin-top: 8px; font-size: 12.5px; line-height: 1.7; color: var(--dsm-text-2); }
.dsm-modal-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 16px; }
.dsm-quote {
  margin-top: 10px;
  padding: 8px 10px;
  border-radius: var(--dsm-radius-sm);
  background: var(--dsm-surface-2);
  font-size: 12.5px;
  color: var(--dsm-text);
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
`
