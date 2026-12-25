/**
 * dsh-shared-memories — 宿主外壳适配：源列表侧栏、顶栏内容区、分段控件、按钮、输入、卡片、时间轴、记忆行与弹出菜单
 * 由 styles.ts 按原顺序拼接回 CONSOLE_CSS；仅搬运，不改动任何 CSS 字节。
 */

export const HOST_SHELL_CSS = `/* ── 侧栏：源列表 ─────────────────────────────────────────────────────── */
.dsm-sidebar {
  width: 228px;
  flex: 0 0 228px;
  padding: 16px 10px 12px;
  gap: 2px;
  border-right: 1px solid var(--dsm-hairline);
}
.dsm-brand { padding: 2px 8px 14px; }
.dsm-brand-title { font-size: 13.5px; font-weight: 600; letter-spacing: -0.01em; }
.dsm-brand-sub { font-size: 11px; margin-top: 2px; }
.dsm-brand-mark {
  width: 22px;
  height: 22px;
  border-radius: 7px;
  font-size: 12px;
}
.dsm-nav {
  gap: 10px;
  padding: 6px 8px;
  min-height: 32px;
  border: 0;
  border-radius: var(--dsm-radius-xs);
  color: var(--dsm-text);
  font-size: 12.5px;
  font-weight: 450;
}
.dsm-nav:hover { background: var(--dsm-surface-2); }
.dsm-nav[data-active='true'] {
  background: color-mix(in srgb, var(--dsm-accent) 13%, transparent);
  border: 0;
  color: var(--dsm-text);
  font-weight: 600;
}
.dsm-nav[data-active='true'] .dsm-nav-icon { color: var(--dsm-accent); opacity: 1; }
.dsm-nav-icon { width: 16px; height: 16px; flex: 0 0 16px; opacity: 0.72; }
/* 提示语改成 title 气泡后不再占行；这条规则兜住旧渲染留下的节点。 */
.dsm-nav-hint { display: none; }
.dsm-sidebar-foot {
  padding: 10px 8px 2px;
  font-size: 10.5px;
  line-height: 1.65;
  color: var(--dsm-text-2);
  border-top: 1px solid var(--dsm-hairline);
}

/* ── 顶栏与内容区 ─────────────────────────────────────────────────────── */
.dsm-header {
  min-height: 52px;
  padding: 9px 18px;
  gap: 8px;
  border-bottom: 1px solid var(--dsm-hairline);
  background: color-mix(in srgb, var(--dsm-surface) 84%, transparent);
}
.dsm-content { padding: 20px 22px 36px; }
.dsm-page { max-width: 940px; gap: 16px; }

/* ── 分段控件：取代一排并列胶囊 ─────────────────────────────────────────── */
.dsm-nav-inline {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  margin: 10px 18px 0;
  padding: 2px;
  border-radius: 10px;
  background: var(--dsm-surface-2);
  align-self: flex-start;
}
.dsm-nav-inline .dsm-pill {
  height: 26px;
  padding: 0 12px;
  border: 0;
  border-radius: var(--dsm-radius-xs);
  background: transparent;
  color: var(--dsm-text-2);
  font-size: 12px;
  font-weight: 500;
}
.dsm-nav-inline .dsm-pill:hover { color: var(--dsm-text); background: transparent; }
.dsm-nav-inline .dsm-pill[data-active='true'] {
  background: var(--dsm-surface);
  color: var(--dsm-text);
  font-weight: 600;
  box-shadow: var(--dsm-shadow-1), 0 0 0 0.5px var(--dsm-hairline);
}

/* ── 按钮 ─────────────────────────────────────────────────────────────── */
.dsm-btn {
  height: 30px;
  padding: 0 12px;
  border-radius: 9px;
  border: 1px solid var(--dsm-line);
  background: var(--dsm-surface);
  font-size: 12.5px;
  font-weight: 500;
  letter-spacing: -0.005em;
  box-shadow: none;
}
.dsm-btn:hover { border-color: var(--dsm-line-strong); background: var(--dsm-surface); }
.dsm-btn--sm { height: 28px; padding: 0 10px; font-size: 12px; }
.dsm-btn--primary {
  border-color: transparent;
  background: var(--dsm-accent);
  color: var(--dsw-alias-label-primary-foreground, var(--dsm-accent-ink, #fff));
}
.dsm-btn--primary:hover { background: color-mix(in srgb, var(--dsm-accent) 88%, #000); border-color: transparent; }
.dsm-btn--ghost { border-color: transparent; background: transparent; color: var(--dsm-text-2); }
.dsm-btn--ghost:hover { background: var(--dsm-surface-2); color: var(--dsm-text); }
.dsm-btn--danger { border-color: transparent; background: color-mix(in srgb, var(--dsm-danger) 14%, transparent); color: var(--dsm-danger); }
.dsm-btn--danger:hover { background: color-mix(in srgb, var(--dsm-danger) 22%, transparent); }

/* ── 输入与搜索 ───────────────────────────────────────────────────────── */
.dsm-input {
  height: 32px;
  padding: 0 10px;
  border-radius: 9px;
  border: 1px solid transparent;
  background: var(--dsm-surface-2);
  font-size: 12.5px;
}
.dsm-input:hover { background: color-mix(in srgb, var(--dsm-surface-2) 70%, var(--dsm-surface)); }
.dsm-input:focus {
  border-color: color-mix(in srgb, var(--dsm-accent) 40%, transparent);
  background: var(--dsm-surface);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--dsm-accent) 22%, transparent);
}
.dsm-input--sm { height: 28px; font-size: 12px; }

/* ── 胶囊筛选 ─────────────────────────────────────────────────────────── */
.dsm-pill {
  height: 26px;
  padding: 0 10px;
  border-radius: 999px;
  border: 1px solid var(--dsm-line);
  background: var(--dsm-surface);
  font-size: 12px;
  font-weight: 500;
  color: var(--dsm-text-2);
}
.dsm-pill[data-active='true'] {
  border-color: color-mix(in srgb, var(--dsm-accent) 38%, transparent);
  background: color-mix(in srgb, var(--dsm-accent) 13%, transparent);
  color: var(--dsm-accent);
  font-weight: 600;
}
.dsm-pill--quiet { border-style: dashed; background: transparent; }

/* ── 卡片：分组容器 ───────────────────────────────────────────────────── */
.dsm-card {
  padding: 15px 16px;
  border-radius: var(--dsm-radius);
  border: 1px solid var(--dsm-hairline);
  background: var(--dsm-surface);
  box-shadow: var(--dsm-shadow-1);
}
.dsm-card:hover { border-color: var(--dsm-hairline); box-shadow: var(--dsm-shadow-1); }
.dsm-card--flat { box-shadow: none; background: transparent; border-color: transparent; padding: 0; }
.dsm-card-head { gap: 8px; margin-bottom: 10px; }
.dsm-card-title { font-size: 13px; font-weight: 620; letter-spacing: -0.005em; }
.dsm-card-body { font-size: 12.5px; line-height: 1.6; color: var(--dsm-text-2); }
.dsm-card-foot {
  margin-top: 12px;
  padding-top: 10px;
  border-top: 1px solid var(--dsm-hairline);
}

/* ── 标签与状态点 ─────────────────────────────────────────────────────── */
.dsm-tag {
  height: 20px;
  padding: 0 7px;
  border-radius: 6px;
  font-size: 10.5px;
  font-weight: 550;
  letter-spacing: 0.005em;
}
.dsm-dot { width: 7px; height: 7px; }

/* ── 时间轴：左侧一条细轨 + 节点圆点 ───────────────────────────────────── */
.dsm-timeline { position: relative; padding-left: 4px; }
.dsm-node { position: relative; padding-left: 18px; }
.dsm-node::before {
  content: '';
  position: absolute;
  left: 3px;
  top: 4px;
  bottom: 4px;
  width: 1px;
  background: var(--dsm-hairline);
}
.dsm-node::after {
  content: '';
  position: absolute;
  left: 0;
  top: 13px;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--dsm-accent);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--dsm-accent) 14%, transparent);
}
.dsm-node:first-child::before { top: 13px; }
.dsm-node:last-child::before { bottom: auto; height: 13px; }
.dsm-node-card {
  padding: 12px 14px;
  border-radius: var(--dsm-radius-sm);
  border: 1px solid var(--dsm-hairline);
  background: var(--dsm-surface);
  box-shadow: var(--dsm-shadow-1);
}
.dsm-node-card:hover { box-shadow: var(--dsm-shadow-2); }
.dsm-node-meta { font-size: 11px; color: var(--dsm-text-2); }
.dsm-node-summary { font-size: 12.5px; margin-top: 4px; }

/* ── 记忆行 ───────────────────────────────────────────────────────────── */
.dsm-row--wrap {
  padding: 12px 0;
  border-bottom: 1px solid var(--dsm-hairline);
}
.dsm-row--wrap:last-child { border-bottom: 0; }

/* ── 弹出菜单 ─────────────────────────────────────────────────────────── */
.dsm-menu {
  padding: 5px;
  border-radius: 12px;
  border: 1px solid var(--dsm-hairline);
  box-shadow: var(--dsm-shadow-pop);
}
.dsm-menu-item {
  height: 30px;
  padding: 0 8px;
  border-radius: var(--dsm-radius-xs);
  font-size: 12.5px;
}
`
