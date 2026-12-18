export const POPUP_BASE_STYLES = `
      *, *::before, *::after {
        box-sizing: border-box;
      }
      html {
        background: var(--dsw-alias-bg-base);
        scrollbar-color: var(--dsw-alias-border-l3) transparent;
      }
      ::-webkit-scrollbar {
        width: 10px;
        height: 10px;
      }
      ::-webkit-scrollbar-track {
        background: transparent;
      }
      ::-webkit-scrollbar-thumb {
        background: var(--dsw-alias-border-l3);
        border: 3px solid transparent;
        border-radius: 999px;
        background-clip: padding-box;
      }
      body {
        width: 320px;
        margin: 0;
        padding: 14px 14px 16px;
        font-family: var(--wc-font-sans);
        font-size: var(--wc-text-md);
        line-height: var(--wc-leading-normal);
        background: var(--dsw-alias-bg-base);
        color: var(--dsw-alias-label-primary);
        -webkit-font-smoothing: antialiased;
      }
      h2 {
        margin: 0 0 10px 0;
        padding: 1px 2px 0;
        font-size: 14px;
        font-weight: 600;
        line-height: 1.4;
        letter-spacing: 0.01em;
        color: var(--dsw-alias-label-primary);
        display: flex;
        align-items: center;
        gap: 8px;
      }
      .status-dot {
        width: 8px;
        height: 8px;
        flex: none;
        border-radius: 50%;
        background: var(--dsw-alias-label-tertiary);
      }
      .status-dot.online {
        background: var(--wc-success);
        box-shadow: 0 0 0 3px color-mix(in srgb, var(--wc-success) 22%, transparent);
      }
      .status-dot.suspended {
        background: var(--wc-warning);
        box-shadow: 0 0 0 3px color-mix(in srgb, var(--wc-warning) 22%, transparent);
      }
      .status-dot.expired {
        background: var(--wc-danger);
        box-shadow: 0 0 0 3px color-mix(in srgb, var(--wc-danger) 22%, transparent);
      }
      .status-dot.disconnected {
        background: var(--wc-danger);
        box-shadow: 0 0 0 3px color-mix(in srgb, var(--wc-danger) 22%, transparent);
      }

      .card {
        background: var(--dsw-alias-bg-layer-1);
        border-radius: var(--dsw-radius-md);
        padding: 12px;
        margin-bottom: 0;
        border: 1px solid var(--wc-border);
      }
      .connected-stack {
        display: flex;
        flex-direction: column;
        gap: 10px;
      }
      .connected-stack .card {
        margin-bottom: 0;
      }
      .connected-stack .status-card {
        flex-direction: column;
        align-items: flex-start;
        gap: 3px;
      }
      .connected-stack .status-meta {
        text-align: left;
        white-space: normal;
        color: var(--dsw-alias-label-secondary);
      }
      .status-card {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        padding: 13px 14px;
      }
      .status-card.disconnected {
        border-color: color-mix(in srgb, var(--wc-danger) 32%, var(--wc-border));
        background: color-mix(in srgb, var(--wc-danger) 7%, var(--dsw-alias-bg-layer-1));
      }
      .status-card.suspended {
        border-color: color-mix(in srgb, var(--wc-warning) 32%, var(--wc-border));
        background: color-mix(in srgb, var(--wc-warning) 7%, var(--dsw-alias-bg-layer-1));
      }
      .status-card.expired {
        border-color: color-mix(in srgb, var(--wc-danger) 28%, var(--wc-border));
        background: color-mix(in srgb, var(--wc-danger) 6%, var(--dsw-alias-bg-layer-1));
      }
      .status-card.checking {
        border-color: var(--wc-border);
        background: var(--dsw-alias-bg-layer-1);
      }
      .status-strip {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        min-height: 20px;
        padding: 0 2px;
      }
      .status-strip .connection-label {
        font-size: var(--wc-text-sm);
        font-weight: 500;
      }
      .connection-label {
        color: var(--dsw-alias-label-primary);
        font-weight: 600;
        line-height: 1.4;
      }
      .connection-label.disconnected,
      .connection-label.expired {
        color: var(--wc-danger);
      }
      .connection-label.suspended {
        color: var(--wc-warning);
      }
      .connection-label.checking {
        color: var(--wc-accent);
      }
      .status-meta {
        flex: none;
        color: var(--dsw-alias-label-tertiary);
        font-size: var(--wc-text-xs);
        line-height: 1.4;
        text-align: right;
        white-space: nowrap;
        font-variant-numeric: tabular-nums;
      }
      .settings-card {
        padding: 2px 12px;
      }
      .disconnected-stack {
        display: flex;
        flex-direction: column;
        gap: 8px;
      }
      .disconnected-stack .card {
        margin-bottom: 0;
      }
      .suspended-hint {
        color: var(--wc-warning);
        font-size: var(--wc-text-sm);
      }
      .expired-card {
        background: color-mix(in srgb, var(--wc-warning) 8%, var(--dsw-alias-bg-layer-1));
        border: 1px solid color-mix(in srgb, var(--wc-warning) 30%, var(--wc-border));
        border-radius: var(--dsw-radius-lg);
        padding: 14px;
      }
      .expired-desc {
        color: var(--dsw-alias-label-secondary);
        font-size: var(--wc-text-xs);
      }
      .section-title {
        color: var(--dsw-alias-label-tertiary);
        font-size: var(--wc-text-xs);
        font-weight: 600;
        letter-spacing: 0.03em;
        margin-bottom: 6px;
      }
      .section-subtitle {
        margin: 2px 0 0;
        color: var(--dsw-alias-label-tertiary);
        font-size: var(--wc-text-xs);
        line-height: 1.45;
      }
      .help-card {
        border-radius: var(--dsw-radius-md);
        background: var(--dsw-alias-bg-layer-1);
        border: 1px solid var(--wc-border);
      }
      .help-summary {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        padding: 10px 12px;
        cursor: pointer;
        list-style: none;
        color: var(--dsw-alias-label-secondary);
        font-size: var(--wc-text-xs);
        font-weight: 500;
      }
      .help-summary::-webkit-details-marker {
        display: none;
      }
      .help-summary:hover {
        color: var(--dsw-alias-label-primary);
      }
      .help-summary .section-title {
        margin: 0;
        color: inherit;
        font-size: inherit;
        letter-spacing: 0.01em;
      }
      .help-caret {
        flex: none;
        width: 6px;
        height: 6px;
        margin-right: 2px;
        border-right: 1.5px solid currentColor;
        border-bottom: 1.5px solid currentColor;
        transform: rotate(45deg);
        transition: transform var(--wc-dur-fast) ease;
      }
      .help-card[open] .help-caret {
        margin-top: 4px;
        transform: rotate(225deg);
      }
      .help-body {
        display: flex;
        flex-direction: column;
        gap: 10px;
        padding: 10px 12px 12px;
        border-top: 1px solid var(--wc-border);
      }
      .help-label {
        margin: 0 0 2px;
        color: var(--dsw-alias-label-secondary);
        font-size: var(--wc-text-xs);
        font-weight: 600;
      }
      .marketplace-block {
        display: flex;
        flex-direction: column;
        gap: 2px;
      }
      .install-desc {
        color: var(--dsw-alias-label-secondary);
        font-size: var(--wc-text-xs);
        line-height: 1.55;
      }
      .marketplace-hint {
        margin: 0;
        color: var(--dsw-alias-label-tertiary);
        font-size: var(--wc-text-xs);
      }
      .marketplace-query {
        color: var(--wc-accent);
        font-weight: 600;
      }
      .subtle-link-row {
        display: flex;
        justify-content: flex-end;
      }
      .btn.link-button {
        width: auto;
        min-height: 28px;
        padding: 4px 8px;
        background: transparent;
        border-color: transparent;
        color: var(--dsw-alias-label-tertiary);
        font-size: var(--wc-text-xs);
        font-weight: 500;
      }
      .btn.link-button:hover {
        background: var(--dsw-alias-interactive-bg-hover);
        color: var(--dsw-alias-label-secondary);
      }
      .text-button {
        flex: none;
        min-height: 26px;
        padding: 3px 7px;
        border: 0;
        border-radius: 6px;
        background: transparent;
        color: var(--dsw-alias-label-tertiary);
        cursor: pointer;
        font: inherit;
        font-size: var(--wc-text-xs);
        transition: color var(--wc-dur-fast) ease-out, background-color var(--wc-dur-fast) ease-out;
      }
      .text-button:hover {
        background: var(--dsw-alias-interactive-bg-hover);
        color: var(--dsw-alias-label-primary);
      }
      .text-button:disabled {
        opacity: 0.5;
        cursor: default;
      }
      .btn {
        display: flex;
        align-items: center;
        justify-content: center;
        width: 100%;
        min-height: 36px;
        padding: 8px 12px;
        background: var(--dsw-alias-button-primary-fill);
        border: 1px solid transparent;
        border-radius: var(--dsw-radius-md);
        color: var(--dsw-alias-label-primary-foreground);
        cursor: pointer;
        font-family: inherit;
        font-size: var(--wc-text-md);
        font-weight: 600;
        line-height: 1.4;
        text-align: center;
        text-decoration: none;
        transition: background-color var(--wc-dur-fast) ease-out, border-color var(--wc-dur-fast) ease-out;
      }
      .btn:hover {
        background: var(--dsw-alias-button-primary-hover);
      }
      .btn:disabled {
        background: var(--dsw-specific-input-major);
        border-color: var(--wc-border);
        color: var(--dsw-alias-label-tertiary);
        cursor: not-allowed;
      }
      .btn[data-state="success"] {
        background: var(--wc-success);
        color: var(--wc-on-filled);
      }
      .btn[data-state="error"] {
        background: var(--wc-danger);
        color: var(--wc-on-filled);
      }
      .btn.secondary {
        background: transparent;
        border-color: var(--wc-border);
        color: var(--dsw-alias-label-primary);
        margin-top: 4px;
      }
      .btn.secondary:hover {
        background: var(--dsw-alias-interactive-bg-hover);
        border-color: var(--dsw-alias-border-l3);
      }
`;
