/**
 * dsh-shared-memories — 设计令牌：宿主令牌映射、明暗主题与兜底值
 * 由 styles.ts 按原顺序拼接回 CONSOLE_CSS；仅搬运，不改动任何 CSS 字节。
 */

export const TOKENS_CSS = `/* ── 设计令牌 ───────────────────────────────────────────────────────────── */
:root {
  --dsm-radius-lg: 18px;
  --dsm-radius: 14px;
  --dsm-radius-sm: 10px;

  --dsm-bg: var(--dsw-alias-bg-base, #f4f5f7);
  --dsm-surface: var(--dsw-alias-bg-layer-1, #ffffff);
  --dsm-surface-2: var(--dsw-alias-bg-layer-2, #f2f3f6);
  --dsm-surface-3: var(--dsw-alias-bg-layer-2, #e9ebf0);
  --dsm-overlay: var(--dsw-alias-bg-overlay, #ffffff);
  --dsm-sidebar: var(--dsw-specific-sidebar-fill, rgba(249, 250, 252, 0.9));

  --dsm-line: var(--dsw-alias-border-l1, rgba(17, 24, 39, 0.09));
  --dsm-line-strong: var(--dsw-alias-border-l2, rgba(17, 24, 39, 0.18));

  --dsm-text: var(--dsw-alias-label-primary, #111827);
  --dsm-text-2: var(--dsw-alias-label-secondary, #667085);
  --dsm-accent: var(--dsw-alias-brand-primary, #4f46e5);
  --dsm-ok: var(--dsw-alias-state-success-primary, #0f7b5f);
  --dsm-warn: var(--dsw-alias-state-warn-primary, #b25e09);
  --dsm-danger: var(--dsw-alias-state-error-primary, #c0362c);
  --dsm-idle: var(--dsw-alias-state-idle-primary, #98a2b3);
  /* 主按钮文字色：浅色主题用白字，深色主题的品牌色变浅，得反过来用近黑字，
     否则白字压浅紫只有 2.3:1（低于 AA）。 */
  --dsm-accent-ink: #ffffff;
  /* 「将注入给模型的系统提示」用的常规材质：比页面表面更致密一点，长文本才读得清。 */
  --dsm-sheet: rgba(255, 255, 255, 0.86);

  --dsm-shadow-1: 0 1px 2px rgba(16, 24, 40, 0.05);
  --dsm-shadow-2: 0 1px 2px rgba(16, 24, 40, 0.05), 0 14px 34px -26px rgba(16, 24, 40, 0.5);
  --dsm-shadow-pop: 0 24px 60px -28px rgba(9, 13, 24, 0.55);

  /* 喜悦刻意给绿色（用户明确要求：焦虑橘、喜悦绿），不跟着"暖色系"走。 */
  --dsm-joy: #15803d;
  --dsm-anxiety: #c2410c;
  --dsm-frustration: #be123c;
  --dsm-pride: #7c3aed;
  --dsm-curiosity: #0369a1;
  --dsm-anger: #dc2626;
  --dsm-sadness: #2563eb;
  --dsm-neutral: #64748b;

  --dsm-font-mono: ui-monospace, SFMono-Regular, "Cascadia Code", Menlo, Consolas, monospace;
}

/* 深色：宿主有令牌时令牌优先（var 的第一顺位），没有时才用兜底值。
   DSH 用 body[data-ds-dark-theme] 标记深色（dsh-client-ui-layout 的 DARK_ATTRIBUTE），
   此前写的 [data-dsm-theme='dark'] 从来没人设置过——整块深色兜底值形同废码，
   插件自有令牌（情绪色、阴影）在深色下仍是浅色值，绿色喜悦压在深灰底上读不清。 */
:root[data-ds-dark-theme],
body[data-ds-dark-theme],
.dark,
[data-dsm-theme='dark'] {
  --dsm-bg: var(--dsw-alias-bg-base, #0d0f14);
  --dsm-surface: var(--dsw-alias-bg-layer-1, #16191f);
  --dsm-surface-2: var(--dsw-alias-bg-layer-2, #1d2129);
  --dsm-surface-3: var(--dsw-alias-bg-layer-2, #232833);
  --dsm-overlay: var(--dsw-alias-bg-overlay, #171b22);
  --dsm-sidebar: var(--dsw-specific-sidebar-fill, rgba(18, 21, 27, 0.92));

  --dsm-line: var(--dsw-alias-border-l1, rgba(255, 255, 255, 0.09));
  --dsm-line-strong: var(--dsw-alias-border-l2, rgba(255, 255, 255, 0.18));

  --dsm-text: var(--dsw-alias-label-primary, #e8eaee);
  --dsm-text-2: var(--dsw-alias-label-secondary, #9aa3b2);
  --dsm-accent: var(--dsw-alias-brand-primary, #8b8cf9);
  --dsm-ok: var(--dsw-alias-state-success-primary, #4ade9f);
  --dsm-warn: var(--dsw-alias-state-warn-primary, #f5b544);
  --dsm-danger: var(--dsw-alias-state-error-primary, #ff7a72);
  --dsm-idle: var(--dsw-alias-state-idle-primary, #7b8496);
  --dsm-accent-ink: #0b0e14;
  --dsm-sheet: rgba(28, 28, 30, 0.82);

  --dsm-shadow-1: 0 1px 2px rgba(0, 0, 0, 0.4);
  --dsm-shadow-2: 0 1px 2px rgba(0, 0, 0, 0.4), 0 18px 40px -30px rgba(0, 0, 0, 0.9);
  --dsm-shadow-pop: 0 28px 70px -30px rgba(0, 0, 0, 0.9);

  --dsm-joy: #4ade80;
  --dsm-anxiety: #fb923c;
  --dsm-frustration: #fb7185;
  --dsm-pride: #c4b5fd;
  --dsm-curiosity: #7dd3fc;
  --dsm-anger: #f87171;
  --dsm-sadness: #93c5fd;
  --dsm-neutral: #cbd5e1;
}
`
