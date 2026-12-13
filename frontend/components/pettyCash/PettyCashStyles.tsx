export default function PettyCashStyles() {
    return <style>{`
.petty-cash-workflow {
  min-width: 0;
  font-size: 14px;
  color: var(--text-primary, #0f172a);
}
.petty-cash-workflow h1 {
  font-size: 1.5rem !important;
  font-weight: 900 !important;
  letter-spacing: -0.025em;
  line-height: 1.25;
}
.petty-cash-workflow h2 {
  font-size: 1.25rem !important;
  font-weight: 900 !important;
  letter-spacing: -0.02em;
  line-height: 1.3;
}
.petty-cash-workflow h3 {
  font-size: 0.875rem !important;
  font-weight: 800 !important;
  letter-spacing: -0.01em;
  line-height: 1.4;
}
.pc-header, .pc-summary {
  padding: 20px;
}
.pc-routing-body, .pc-modal-body {
  padding: 24px;
}
.pc-detail-summary {
  padding: 18px;
}
.petty-cash-workflow label, .pc-field-label {
  font-size: 11px;
  font-weight: 800;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--text-secondary, #64748b);
  line-height: 1.5;
}
.petty-cash-workflow .pc-input {
  display: block;
  width: 100%;
  min-width: 0;
  min-height: 42px;
  border: 1px solid var(--border, #cbd5e1);
  border-radius: 12px;
  padding: 10px 14px;
  background: var(--surface, #ffffff);
  color: var(--text-primary, #0f172a);
  margin-top: 6px;
  font-size: 13px;
  font-weight: 500;
  transition: border-color 0.15s ease, box-shadow 0.15s ease;
}
.dark .petty-cash-workflow .pc-input {
  border-color: #30363d;
  background: #0d1117;
  color: #f0f6fc;
}
.petty-cash-workflow textarea.pc-input {
  min-height: 92px;
  resize: vertical;
}
.petty-cash-workflow .pc-input:focus, .pc-select-trigger:focus-visible, .pc-select-open {
  outline: none;
  border-color: var(--primary, #0ea5e9);
  box-shadow: 0 0 0 3px rgba(var(--primary-rgb, 14, 165, 233), 0.15);
}
.petty-cash-workflow .pc-input:disabled {
  background: var(--surface-elevated, #f1f5f9);
  opacity: 0.6;
}
.dark .petty-cash-workflow .pc-input:disabled {
  background: #161b22;
  opacity: 0.5;
}
.petty-cash-workflow .pc-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-height: 40px;
  border: 1px solid transparent;
  border-radius: 12px;
  padding: 10px 18px;
  background: var(--primary, #0ea5e9);
  color: #ffffff;
  font-size: 12px;
  line-height: 1.4;
  font-weight: 900;
  letter-spacing: 0.02em;
  box-shadow: 0 4px 12px rgba(var(--primary-rgb, 14, 165, 233), 0.2);
  transition: all 0.2s cubic-bezier(0.4, 0, 0.2, 1);
  cursor: pointer;
}
.petty-cash-workflow .pc-button:hover:not(:disabled) {
  filter: brightness(1.08);
  transform: translateY(-1px);
  box-shadow: 0 6px 16px rgba(var(--primary-rgb, 14, 165, 233), 0.28);
}
.petty-cash-workflow .pc-button:active:not(:disabled) {
  transform: scale(0.97);
}
.petty-cash-workflow .pc-button-secondary {
  background: var(--surface-elevated, #f8fafc);
  border: 1px solid var(--border, #e2e8f0);
  color: var(--text-primary, #0f172a);
  box-shadow: none;
  font-weight: 700;
}
.petty-cash-workflow .pc-button-secondary:hover:not(:disabled) {
  background: var(--surface, #ffffff);
  border-color: var(--primary, #0ea5e9);
  color: var(--primary-dark, var(--primary, #0ea5e9));
}
.dark .petty-cash-workflow .pc-button-secondary {
  background: #21262d;
  border-color: #30363d;
  color: #f0f6fc;
}
.dark .petty-cash-workflow .pc-button-secondary:hover:not(:disabled) {
  background: #30363d;
  border-color: #58a6ff;
  color: #ffffff;
}
.petty-cash-workflow .pc-button-danger {
  background: rgba(239, 68, 68, 0.08);
  border: 1px solid rgba(239, 68, 68, 0.2);
  color: #ef4444;
  box-shadow: none;
}
.petty-cash-workflow .pc-button-danger:hover:not(:disabled) {
  background: rgba(239, 68, 68, 0.15);
  border-color: #ef4444;
  color: #dc2626;
}
.dark .petty-cash-workflow .pc-button-danger {
  background: rgba(239, 68, 68, 0.12);
  border-color: rgba(239, 68, 68, 0.3);
  color: #f87171;
}
.petty-cash-workflow button:disabled {
  opacity: 0.45;
  cursor: not-allowed;
  transform: none !important;
  box-shadow: none !important;
}
.petty-cash-workflow button:focus-visible, .pc-select-option:focus-visible {
  outline: 2px solid var(--primary, #0ea5e9);
  outline-offset: 3px;
}
.petty-cash-workflow input[type=checkbox] {
  accent-color: var(--primary, #0ea5e9);
  width: 16px;
  height: 16px;
  vertical-align: middle;
}
.pc-panel {
  min-width: 0;
  border: 1px solid var(--border, #e2e8f0);
  border-radius: 20px;
  background: var(--surface, #ffffff);
  box-shadow: 0 1px 3px 0 rgba(0, 0, 0, 0.04);
  transition: border-color 0.2s ease, box-shadow 0.2s ease;
}
.dark .pc-panel {
  border-color: #30363d;
  background: #161b22;
  box-shadow: 0 1px 3px 0 rgba(0, 0, 0, 0.25);
}
.pc-panel-heading {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 20px 24px;
  border-bottom: 1px solid var(--border, #e2e8f0);
}
.dark .pc-panel-heading {
  border-color: #30363d;
}
.pc-panel-footer {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 18px 24px;
  border-top: 1px solid var(--border, #e2e8f0);
  background: var(--surface-elevated, #f8fafc);
  border-radius: 0 0 20px 20px;
}
.dark .pc-panel-footer {
  border-color: #30363d;
  background: #1c2128;
}
.pc-icon-tile {
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  width: 44px;
  height: 44px;
  border-radius: 14px;
  background: rgba(var(--primary-rgb, 14, 165, 233), 0.1);
  color: var(--primary-dark, var(--primary, #0ea5e9));
  border: 1px solid rgba(var(--primary-rgb, 14, 165, 233), 0.15);
}
.pc-routing-stage {
  min-width: 0;
  border: 1px solid var(--border, #e2e8f0);
  border-radius: 16px;
  padding: 20px;
  background: var(--surface-elevated, #f8fafc);
}
.dark .pc-routing-stage {
  border-color: #30363d;
  background: #1c2128;
}
.pc-help {
  font-size: 12px;
  color: var(--text-secondary, #64748b);
  line-height: 1.6;
  margin-top: 10px;
}
.dark .pc-help {
  color: #8b949e;
}
.pc-field-label {
  display: block;
  margin-bottom: 6px;
  color: var(--text-primary, #0f172a);
}
.dark .pc-field-label {
  color: #f0f6fc;
}
.pc-select-trigger {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  width: 100%;
  min-height: 44px;
  padding: 10px 14px;
  border: 1px solid var(--border, #cbd5e1);
  border-radius: 12px;
  background: var(--surface, #ffffff);
  color: var(--text-primary, #0f172a);
  font-size: 13px;
  font-weight: 500;
  transition: border-color 0.15s ease, box-shadow 0.15s ease;
}
.dark .pc-select-trigger {
  border-color: #30363d;
  background: #0d1117;
  color: #f0f6fc;
}
.pc-select-menu {
  position: absolute;
  top: 100%;
  left: 0;
  right: 0;
  z-index: 50;
  margin-top: 6px;
  background: var(--surface, #ffffff);
  border: 1px solid var(--border, #cbd5e1);
  border-radius: 16px;
  box-shadow: 0 10px 25px -5px rgba(0, 0, 0, 0.1), 0 8px 10px -6px rgba(0, 0, 0, 0.1);
  overflow: hidden;
}
.dark .pc-select-menu {
  background: #161b22;
  border-color: #30363d;
  box-shadow: 0 10px 25px -5px rgba(0, 0, 0, 0.4);
}
.pc-select-option {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 14px;
  border-radius: 10px;
  cursor: pointer;
  font-size: 13px;
  transition: background 0.12s ease;
}
.pc-select-option:hover {
  background: rgba(var(--primary-rgb, 14, 165, 233), 0.1);
}
.dark .pc-select-option:hover {
  background: rgba(255, 255, 255, 0.06);
}
.pc-table-wrap {
  min-width: 0;
  overflow-x: auto;
  border: 1px solid var(--border, #e2e8f0);
  border-radius: 18px;
  background: var(--surface, #ffffff);
  box-shadow: 0 1px 3px 0 rgba(0, 0, 0, 0.04);
}
.dark .pc-table-wrap {
  border-color: #30363d;
  background: #161b22;
}
.pc-table-wrap table {
  width: 100%;
  font-size: 13px;
  text-align: left;
  border-collapse: collapse;
}
.pc-table-wrap th {
  padding: 14px 18px;
  background: var(--surface-elevated, #f8fafc);
  color: var(--text-secondary, #64748b);
  font-size: 10px;
  letter-spacing: 0.08em;
  font-weight: 900;
  text-transform: uppercase;
  white-space: nowrap;
  border-bottom: 1px solid var(--border, #e2e8f0);
}
.dark .pc-table-wrap th {
  background: #1c2128;
  color: #8b949e;
  border-color: #30363d;
}
.pc-table-wrap td {
  padding: 14px 18px;
  border-bottom: 1px solid var(--border, #e2e8f0);
  vertical-align: middle;
}
.dark .pc-table-wrap td {
  border-color: #21262d;
}
.pc-table-wrap tbody tr:last-child td {
  border-bottom: 0;
}
.pc-table-wrap tbody tr:hover {
  background: var(--surface-elevated, #f8fafc);
}
.dark .pc-table-wrap tbody tr:hover {
  background: rgba(255, 255, 255, 0.03);
}
.pc-table-wrap td .pc-input {
  margin-top: 0;
}
.pc-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 56px 20px;
  text-align: center;
  color: var(--text-secondary, #64748b);
}
.dark .pc-empty {
  color: #8b949e;
}
.pc-empty > svg {
  color: var(--primary, #0ea5e9);
  margin-bottom: 4px;
}
.pc-empty h3 {
  font-size: 15px;
  font-weight: 800;
  color: var(--text-primary, #0f172a);
}
.dark .pc-empty h3 {
  color: #f0f6fc;
}
.pc-empty p {
  font-size: 13px;
  max-width: 400px;
  line-height: 1.6;
}
.pc-alert, .pc-notice, .pc-success {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  padding: 14px 18px;
  border-radius: 14px;
  font-size: 13px;
  line-height: 1.6;
  overflow-wrap: anywhere;
}
.pc-alert {
  background: rgba(239, 68, 68, 0.08);
  border: 1px solid rgba(239, 68, 68, 0.25);
  color: #ef4444;
}
.dark .pc-alert {
  background: rgba(239, 68, 68, 0.12);
  border-color: rgba(239, 68, 68, 0.3);
  color: #f87171;
}
.pc-notice {
  background: rgba(245, 158, 11, 0.08);
  border: 1px solid rgba(245, 158, 11, 0.25);
  color: var(--text-primary, #0f172a);
}
.dark .pc-notice {
  background: rgba(245, 158, 11, 0.12);
  border-color: rgba(245, 158, 11, 0.3);
  color: #f0f6fc;
}
.pc-success {
  background: rgba(16, 185, 129, 0.08);
  border: 1px solid rgba(16, 185, 129, 0.25);
  color: var(--text-primary, #0f172a);
}
.dark .pc-success {
  background: rgba(16, 185, 129, 0.12);
  border-color: rgba(16, 185, 129, 0.3);
  color: #f0f6fc;
}
.pc-status {
  display: inline-flex;
  align-items: center;
  border-radius: 8px;
  padding: 3px 8px;
  background: rgba(var(--primary-rgb, 14, 165, 233), 0.1);
  border: 1px solid rgba(var(--primary-rgb, 14, 165, 233), 0.2);
  color: var(--primary-dark, var(--primary, #0ea5e9));
  font-size: 9px;
  font-weight: 900;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  white-space: nowrap;
}
.pc-status[data-status=closed], .pc-status[data-status=paid], .pc-status[data-status=approved], .pc-status[data-status=accepted] {
  background: rgba(16, 185, 129, 0.1);
  border-color: rgba(16, 185, 129, 0.25);
  color: #10b981;
}
.dark .pc-status[data-status=closed], .dark .pc-status[data-status=paid], .dark .pc-status[data-status=approved], .dark .pc-status[data-status=accepted] {
  color: #34d399;
}
.pc-status[data-status=rejected], .pc-status[data-status=cancelled] {
  background: rgba(244, 63, 94, 0.1);
  border-color: rgba(244, 63, 94, 0.25);
  color: #f43f5e;
}
.dark .pc-status[data-status=rejected], .dark .pc-status[data-status=cancelled] {
  color: #fb7185;
}
.pc-status[data-status=submitted], .pc-status[data-status=pending_approval], .pc-status[data-status=sent_back] {
  background: rgba(245, 158, 11, 0.1);
  border-color: rgba(245, 158, 11, 0.25);
  color: #d97706;
}
.dark .pc-status[data-status=submitted], .dark .pc-status[data-status=pending_approval], .dark .pc-status[data-status=sent_back] {
  color: #fbbf24;
}
.pc-status[data-status=draft], .pc-status[data-status=withdrawn] {
  background: rgba(148, 163, 184, 0.1);
  border-color: rgba(148, 163, 184, 0.2);
  color: #64748b;
}
.dark .pc-status[data-status=draft], .dark .pc-status[data-status=withdrawn] {
  color: #94a3b8;
}
.pc-upload {
  overflow-wrap: anywhere;
  padding: 18px;
  border: 1px dashed var(--border, #cbd5e1);
  border-radius: 14px;
  background: var(--surface-elevated, #f8fafc);
}
.dark .pc-upload {
  border-color: #30363d;
  background: #1c2128;
}
.pc-upload input[type=file] {
  font-size: 12px;
  font-weight: 500;
  color: var(--text-secondary, #64748b);
}
.dark .pc-upload input[type=file] {
  color: #8b949e;
}
.pc-upload input[type=file]::file-selector-button {
  padding: 8px 14px;
  margin-right: 14px;
  background: var(--surface, #ffffff);
  color: var(--text-primary, #0f172a);
  border: 1px solid var(--border, #cbd5e1);
  border-radius: 10px;
  cursor: pointer;
  font-weight: 800;
  font-size: 12px;
  transition: all 0.15s ease;
}
.dark .pc-upload input[type=file]::file-selector-button {
  background: #21262d;
  border-color: #30363d;
  color: #f0f6fc;
}
.pc-activity {
  border-left: 2px solid var(--border, #e2e8f0);
  margin-left: 8px;
  padding-left: 18px;
}
.dark .pc-activity {
  border-color: #30363d;
}
.pc-activity li {
  position: relative;
  padding: 6px 0;
  line-height: 1.7;
  color: var(--text-secondary, #64748b);
  overflow-wrap: anywhere;
}
.dark .pc-activity li {
  color: #8b949e;
}
.pc-activity li::before {
  content: '';
  position: absolute;
  left: -23px;
  top: 14px;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--primary, #0ea5e9);
  border: 2px solid var(--surface, #ffffff);
}
.dark .pc-activity li::before {
  border-color: #161b22;
}
@media (max-width: 640px) {
  .pc-header, .pc-summary, .pc-routing-body, .pc-modal-body {
    padding: 16px;
  }
  .pc-panel-heading {
    padding: 16px;
  }
  .pc-panel-footer {
    padding: 16px;
  }
  .pc-routing-stage {
    padding: 16px;
  }
  .pc-panel-footer > button {
    width: 100%;
  }
  .pc-empty {
    padding: 36px 16px;
  }
}

/* ---- Mockup look (docs/mockups/petty-cash): Inter, teal, quiet tables. Light mode only; dark mode keeps the rules above. ---- */
.petty-cash-workflow {
  font-family: 'Inter', system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif;
  --font-display: 'Inter', system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif;
  --font-body: 'Inter', system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif;
}
html:not(.dark) .petty-cash-workflow {
  --text-primary: #0F172A; --text-secondary: #64748B; --color-text-primary: #0F172A; --color-text-secondary: #64748B;
  --border: #E2E8F0; --color-border: #E2E8F0; --surface: #FFFFFF; --color-surface: #FFFFFF;
  --surface-elevated: #F8FAFC; --color-surface-elevated: #F8FAFC;
  --pc-heading: #111827; --pc-quiet: #94A3B8; --pc-divider: #F1F5F9; --pc-tabs: #EDF1F4; --pc-soft: rgba(var(--primary-rgb), 0.08);
  color: #0F172A;
}
html:not(.dark) .petty-cash-workflow h1 { font-size: 1.5rem !important; font-weight: 600 !important; letter-spacing: -0.02em; color: var(--pc-heading); }
html:not(.dark) .petty-cash-workflow h2 { font-weight: 600 !important; color: var(--pc-heading); }
html:not(.dark) .petty-cash-workflow h3 { font-weight: 600 !important; }
html:not(.dark) .petty-cash-workflow label, html:not(.dark) .pc-field-label {
  text-transform: none; letter-spacing: 0; font-size: 13px; font-weight: 600; color: #334155;
}
html:not(.dark) .petty-cash-workflow .pc-input { border-radius: 10px; border-color: #E2E8F0; font-size: 14px; font-weight: 400; }
html:not(.dark) .petty-cash-workflow .pc-input:focus { border-color: var(--primary); box-shadow: 0 0 0 3px rgba(var(--primary-rgb), 0.14); }
html:not(.dark) .petty-cash-workflow .pc-button { border-radius: 10px; background: var(--primary); font-weight: 700; letter-spacing: 0; text-transform: none; box-shadow: none; }
html:not(.dark) .petty-cash-workflow .pc-button:hover:not(:disabled) { background: var(--primary-dark); transform: none; box-shadow: none; }
html:not(.dark) .petty-cash-workflow .pc-button-secondary { background: #FFFFFF; color: #0F172A; border: 1px solid #E2E8F0; }
html:not(.dark) .petty-cash-workflow .pc-button-secondary:hover:not(:disabled) { background: #F8FAFC; }
html:not(.dark) .petty-cash-workflow input[type=checkbox] { accent-color: var(--primary); }
html:not(.dark) .pc-panel, html:not(.dark) .pc-table-wrap { border-color: #E2E8F0; border-radius: 12px; box-shadow: 0 1px 2px rgb(16 24 40 / 4%); }
html:not(.dark) .pc-panel-heading { border-color: var(--pc-divider); }
html:not(.dark) .pc-table-wrap th {
  background: #FFFFFF; color: #334155; font-size: 13px; font-weight: 500; letter-spacing: 0; text-transform: none;
  padding: 12px; border-bottom: 1px solid var(--pc-divider);
}
html:not(.dark) .pc-table-wrap td { padding: 12px; border-bottom: 1px solid var(--pc-divider); color: #0F172A; font-size: 14px; }
html:not(.dark) .pc-table-wrap tbody tr:hover { background: #F8FAFC; }
html:not(.dark) .pc-alert { background: #FFF1F2; border-color: #FDA4AF; color: #881337; border-radius: 12px; font-size: 14px; }
html:not(.dark) .pc-notice { background: #FFFBEB; border-color: #FCD34D; color: #78350F; border-radius: 12px; font-size: 14px; }
html:not(.dark) .pc-success { background: rgba(var(--primary-rgb), 0.08); border-color: rgba(var(--primary-rgb), 0.3); color: var(--primary-dark); border-radius: 12px; font-size: 14px; }
html:not(.dark) .pc-status {
  border-radius: 999px; padding: 3px 10px; font-size: 12px; font-weight: 600; text-transform: none; letter-spacing: 0;
  background: #F1F5F9; color: #334155; border: 1px solid #E2E8F0;
}
html:not(.dark) .pc-status[data-status=pending], html:not(.dark) .pc-status[data-status=submitted], html:not(.dark) .pc-status[data-status=pending_approval], html:not(.dark) .pc-status[data-status=settlement_submitted] { background: #FEF3C7; color: #92400E; border-color: #FDE68A; }
html:not(.dark) .pc-status[data-status=approved] { background: #E0F2FE; color: #075985; border-color: #BAE6FD; }
html:not(.dark) .pc-status[data-status=paid] { background: #EDE9FE; color: #5B21B6; border-color: #DDD6FE; }
html:not(.dark) .pc-status[data-status=closed], html:not(.dark) .pc-status[data-status=settled], html:not(.dark) .pc-status[data-status=accepted] { background: rgba(var(--primary-rgb), 0.14); color: var(--primary-dark); border-color: rgba(var(--primary-rgb), 0.3); }
html:not(.dark) .pc-status[data-status=rejected] { background: #FFE4E6; color: #9F1239; border-color: #FECDD3; }
html:not(.dark) .pc-status[data-status=sent_back] { background: #FFEDD5; color: #9A3412; border-color: #FED7AA; }
html:not(.dark) .pc-status[data-status=draft], html:not(.dark) .pc-status[data-status=cancelled], html:not(.dark) .pc-status[data-status=withdrawn] { background: #F1F5F9; color: #334155; border-color: #E2E8F0; }
/* Main list: tabs, tiles, toolbar, bulk bar, row actions. */
.pc-tabs { display: inline-flex; flex-wrap: wrap; gap: 4px; max-width: 100%; border-radius: 12px; padding: 4px; background: var(--pc-tabs, #161b22); }
.dark .pc-tabs { background: #161b22; border: 1px solid #30363d; }
.pc-tab { display: inline-flex; align-items: center; gap: 6px; white-space: nowrap; border-radius: 9px; padding: 9px 16px; font-size: 14px; font-weight: 600; color: var(--text-secondary, #64748B); transition: color .15s, background .15s; }
.pc-tab:hover:not(:disabled):not([aria-pressed=true]) { color: var(--text-primary, #0F172A); }
.pc-tab[aria-pressed=true] { background: var(--surface, #fff); color: var(--primary-dark); font-weight: 700; box-shadow: 0 1px 2px rgba(15, 23, 42, 0.08); }
.dark .pc-tab[aria-pressed=true] { background: #21262d; color: #fff; }
.pc-count { display: inline-flex; height: 20px; min-width: 20px; align-items: center; justify-content: center; border-radius: 10px; background: #B45309; padding: 0 6px; font-size: 11px; font-weight: 700; color: #fff; }
.pc-hbtn { display: inline-flex; align-items: center; gap: 8px; height: 44px; padding: 0 18px; border-radius: 10px; font-size: 15px; font-weight: 700; border: 1px solid var(--border, #E2E8F0); background: var(--surface, #fff); color: var(--text-primary, #0F172A); transition: background .15s; }
.pc-hbtn:hover:not(:disabled) { background: var(--surface-elevated, #F8FAFC); }
.pc-hbtn.pc-hbtn-primary { background: var(--primary); border-color: var(--primary); color: #fff; }
.pc-hbtn.pc-hbtn-primary:hover:not(:disabled) { background: var(--primary-dark); }
.dark .pc-hbtn:not(.pc-hbtn-primary) { background: #161b22; border-color: #30363d; color: #f0f6fc; }
.pc-tile { padding: 16px 20px; }
.pc-tile .pc-tile-l { font-size: 12px; font-weight: 500; color: var(--text-secondary, #64748B); margin: 0; }
.pc-tile .pc-tile-v { font-size: 26px; line-height: 1.2; font-weight: 700; margin: 6px 0 0; color: var(--text-primary, #0F172A); font-variant-numeric: tabular-nums; }
.pc-tile .pc-tile-s { font-size: 12px; color: var(--pc-quiet, #94A3B8); margin: 6px 0 0; }
html:not(.dark) .pc-tile.pc-tile-hero { background: var(--primary); border-color: var(--primary); }
html:not(.dark) .pc-tile.pc-tile-hero .pc-tile-l, html:not(.dark) .pc-tile.pc-tile-hero .pc-tile-s { color: rgba(255, 255, 255, 0.85); }
html:not(.dark) .pc-tile.pc-tile-hero .pc-tile-v { color: #fff; }
.pc-list-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; padding: 16px 20px; border-bottom: 1px solid var(--pc-divider, #30363d); }
.pc-list-head h2 { font-size: 17px !important; margin: 0; }
.pc-bulk { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; padding: 12px 20px; background: var(--pc-soft, rgba(var(--primary-rgb), .15)); border-bottom: 1px solid rgba(var(--primary-rgb), 0.25); font-size: 13px; }
.dark .pc-bulk { border-color: #30363d; }
.pc-bulk .pc-input { margin-top: 0; min-height: 36px; padding: 6px 12px; width: auto; }
.pc-bulk .pc-button { min-height: 32px; padding: 6px 12px; font-size: 13px; }
.pc-sm-btn { display: inline-flex; align-items: center; justify-content: center; min-width: 96px; height: 30px; padding: 0 10px; border-radius: 8px; font-size: 12px; font-weight: 700; white-space: nowrap; background: var(--primary); border: 1px solid var(--primary); color: #fff; }
.pc-sm-btn:hover:not(:disabled) { background: var(--primary-dark); }
.pc-tlink { border: 0; background: none; padding: 0 3px; font-size: 12.5px; font-weight: 700; color: var(--primary-dark); white-space: nowrap; }
.pc-tlink:hover:not(:disabled) { text-decoration: underline; }
.pc-tlink.pc-warn { color: #B45309; }
.pc-tlink.pc-bad { color: #BE123C; }
.pc-l2 { display: block; font-size: 12px; color: var(--text-secondary, #64748B); margin-top: 2px; }
.pc-mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
.pc-list-table th { white-space: normal !important; line-height: 1.3; vertical-align: bottom; }
.pc-list-table.pc-list-tight th, .pc-list-table.pc-list-tight td { padding-left: 9px !important; padding-right: 9px !important; }
.pc-list-table.pc-list-tight th:first-child, .pc-list-table.pc-list-tight td:first-child { padding-left: 16px !important; }
.pc-pager > span { white-space: nowrap; }
.pc-pager { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 8px; padding: 12px 20px; border-top: 1px solid var(--pc-divider, #30363d); font-size: 13px; color: var(--text-secondary, #64748B); }
.pc-pager button { white-space: nowrap; height: 30px; padding: 0 10px; border-radius: 8px; border: 1px solid var(--border, #E2E8F0); background: var(--surface, #fff); font-size: 13px; font-weight: 600; color: var(--text-primary, #0F172A); }
.dark .pc-pager button { background: #161b22; border-color: #30363d; }
.pc-icon-btn { display: inline-flex; align-items: center; justify-content: center; width: 36px; height: 36px; border-radius: 10px; border: 1px solid var(--border, #E2E8F0); background: var(--surface, #fff); color: var(--text-secondary, #64748B); }
.pc-icon-btn:hover:not(:disabled) { color: var(--text-primary, #0F172A); background: var(--surface-elevated, #F8FAFC); }
.dark .pc-icon-btn { background: #161b22; border-color: #30363d; }
.pc-steps { list-style: none; margin: 0; padding: 0; }
.pc-steps li { position: relative; padding: 0 0 18px 34px; }
.pc-steps li::before { content: ""; position: absolute; left: 11px; top: 24px; bottom: 0; width: 2px; background: var(--border, #30363d); }
.pc-steps li:last-child { padding-bottom: 0; }
.pc-steps li:last-child::before { display: none; }
.pc-dot { position: absolute; left: 0; top: 0; width: 24px; height: 24px; border-radius: 50%; display: flex; align-items: center; justify-content: center; font-size: 12px; font-weight: 700; border: 2px solid var(--border, #30363d); background: var(--surface, #161b22); color: var(--text-secondary, #8b949e); }
.pc-steps li[data-state=done] .pc-dot { background: var(--primary); border-color: var(--primary); color: #fff; }
.pc-steps li[data-state=current] .pc-dot { background: #FFFBEB; border-color: #D97706; color: #D97706; }
.pc-steps li[data-state=failed] .pc-dot { background: #BE123C; border-color: #BE123C; color: #fff; }
.pc-step-t { font-size: 14px; font-weight: 700; color: var(--text-primary, #f0f6fc); }
.pc-step-m { font-size: 12px; color: var(--text-secondary, #8b949e); margin-top: 2px; overflow-wrap: anywhere; }
.pc-step-tag { font-size: 11px; font-weight: 600; border: 1px solid var(--border, #30363d); border-radius: 999px; padding: 1px 7px; margin-left: 6px; color: var(--text-secondary, #8b949e); }
/* Stages 2-4: soften the older heavy utility look inside petty cash (light mode only). */
html:not(.dark) .petty-cash-workflow .pc-button-danger { background: #FFFFFF; color: #BE123C; border: 1px solid #FECDD3; }
html:not(.dark) .petty-cash-workflow .pc-button-danger:hover:not(:disabled) { background: #FFF1F2; }
html:not(.dark) .petty-cash-workflow .rounded-3xl, html:not(.dark) .petty-cash-workflow .rounded-2xl, html:not(.dark) .petty-cash-workflow.rounded-3xl { border-radius: 12px; }
/* The app-wide stylesheet doubles p-* and gap-*; petty cash uses the normal Tailwind sizes, as in the mockup. */
html:not(.dark) .petty-cash-workflow .p-1, html:not(.dark) .petty-cash-workflow.p-1 { padding: 4px; }
html:not(.dark) .petty-cash-workflow .gap-1 { gap: 4px; }
html:not(.dark) .petty-cash-workflow .p-2, html:not(.dark) .petty-cash-workflow.p-2 { padding: 8px; }
html:not(.dark) .petty-cash-workflow .gap-2 { gap: 8px; }
html:not(.dark) .petty-cash-workflow .p-3, html:not(.dark) .petty-cash-workflow.p-3 { padding: 12px; }
html:not(.dark) .petty-cash-workflow .gap-3 { gap: 12px; }
html:not(.dark) .petty-cash-workflow .p-4, html:not(.dark) .petty-cash-workflow.p-4 { padding: 16px; }
html:not(.dark) .petty-cash-workflow .gap-4 { gap: 16px; }
html:not(.dark) .petty-cash-workflow .p-5, html:not(.dark) .petty-cash-workflow.p-5 { padding: 20px; }
html:not(.dark) .petty-cash-workflow .gap-5 { gap: 20px; }
html:not(.dark) .petty-cash-workflow .p-6, html:not(.dark) .petty-cash-workflow.p-6 { padding: 24px; }
html:not(.dark) .petty-cash-workflow .gap-6 { gap: 24px; }
html:not(.dark) .petty-cash-workflow .font-black { font-weight: 700; }
html:not(.dark) .petty-cash-workflow .uppercase { text-transform: none; }
html:not(.dark) .petty-cash-workflow .tracking-widest, html:not(.dark) .petty-cash-workflow .tracking-wider, html:not(.dark) .petty-cash-workflow .tracking-wide { letter-spacing: 0; }
html:not(.dark) .petty-cash-workflow .text-\\[9px\\], html:not(.dark) .petty-cash-workflow .text-\\[10px\\], html:not(.dark) .petty-cash-workflow .text-\\[11px\\] { font-size: 12px; }
html:not(.dark) .petty-cash-workflow .shadow-md, html:not(.dark) .petty-cash-workflow .shadow-lg, html:not(.dark) .petty-cash-workflow .shadow-xl { box-shadow: 0 1px 2px rgb(16 24 40 / 6%); }
html:not(.dark) .petty-cash-workflow.shadow-2xl { box-shadow: 0 20px 40px rgb(15 23 42 / 18%); }

/* No green in petty cash (light mode): every emerald utility uses the app's own primary colour tokens. */
html:not(.dark) .petty-cash-workflow .bg-\\[\\#ECFDF5\\] { background-color: rgba(var(--primary-rgb), 0.08); }
html:not(.dark) .petty-cash-workflow .bg-emerald-50 { background-color: rgba(var(--primary-rgb), 0.08); }
html:not(.dark) .petty-cash-workflow .bg-emerald-50\\/60 { background-color: rgba(var(--primary-rgb), 0.08); }
html:not(.dark) .petty-cash-workflow .bg-emerald-50\\/80 { background-color: rgba(var(--primary-rgb), 0.1); }
html:not(.dark) .petty-cash-workflow .bg-emerald-500 { background-color: var(--primary); }
html:not(.dark) .petty-cash-workflow .bg-emerald-500\\/10 { background-color: rgba(var(--primary-rgb), 0.1); }
html:not(.dark) .petty-cash-workflow .bg-emerald-500\\/15 { background-color: rgba(var(--primary-rgb), 0.15); }
html:not(.dark) .petty-cash-workflow .bg-emerald-600 { background-color: var(--primary); }
html:not(.dark) .petty-cash-workflow .border-\\[\\#6EE7B7\\] { border-color: rgba(var(--primary-rgb), 0.3); }
html:not(.dark) .petty-cash-workflow .border-emerald-100 { border-color: rgba(var(--primary-rgb), 0.3); }
html:not(.dark) .petty-cash-workflow .border-emerald-200 { border-color: rgba(var(--primary-rgb), 0.3); }
html:not(.dark) .petty-cash-workflow .border-emerald-500 { border-color: var(--primary); }
html:not(.dark) .petty-cash-workflow .border-emerald-500\\/20 { border-color: rgba(var(--primary-rgb), 0.3); }
html:not(.dark) .petty-cash-workflow .border-emerald-500\\/40 { border-color: rgba(var(--primary-rgb), 0.3); }
html:not(.dark) .petty-cash-workflow .border-emerald-600 { border-color: var(--primary); }
html:not(.dark) .petty-cash-workflow .hover\\:bg-emerald-500\\/10:hover { background-color: rgba(var(--primary-rgb), 0.1); }
html:not(.dark) .petty-cash-workflow .hover\\:bg-emerald-700:hover { background-color: var(--primary-dark); }
html:not(.dark) .petty-cash-workflow .hover\\:text-emerald-700:hover { color: var(--primary-dark); }
html:not(.dark) .petty-cash-workflow .ring-emerald-500 { --tw-ring-color: var(--primary); }
html:not(.dark) .petty-cash-workflow .text-\\[\\#064E3B\\] { color: var(--primary-dark); }
html:not(.dark) .petty-cash-workflow .text-emerald-400 { color: var(--primary-dark); }
html:not(.dark) .petty-cash-workflow .text-emerald-500 { color: var(--primary-dark); }
html:not(.dark) .petty-cash-workflow .text-emerald-600 { color: var(--primary-dark); }
html:not(.dark) .petty-cash-workflow .text-emerald-700 { color: var(--primary-dark); }
html:not(.dark) .petty-cash-workflow .text-emerald-800 { color: var(--primary-dark); }
html:not(.dark) .petty-cash-workflow .text-emerald-900 { color: var(--primary-dark); }
`}</style>;
}
