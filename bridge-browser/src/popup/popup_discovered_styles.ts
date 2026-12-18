export const POPUP_DISCOVERED_STYLES = `
      .discovered-card {
        display: flex;
        flex-direction: column;
        gap: 9px;
      }
      .discovered-heading {
        display: flex;
        align-items: flex-start;
        justify-content: space-between;
        gap: 10px;
      }
      .discovered-heading-copy {
        min-width: 0;
      }
      .discovered-heading .section-title {
        margin: 0;
        color: var(--dsw-alias-label-secondary);
        font-size: var(--wc-text-sm);
        letter-spacing: 0.01em;
      }
      .discovered-list {
        display: flex;
        flex-direction: column;
        gap: 8px;
      }
      .discovered-item {
        display: flex;
        flex-direction: column;
        gap: 10px;
        padding: 12px;
        background: var(--dsw-alias-bg-layer-1);
        border: 1px solid var(--wc-border);
        border-radius: var(--dsw-radius-md);
      }
      .discovered-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
      }
      .discovered-name {
        display: flex;
        flex-direction: column;
        gap: 2px;
        min-width: 0;
        font-size: var(--wc-text-md);
        font-weight: 600;
        color: var(--dsw-alias-label-primary);
      }
      .discovered-meta {
        font-size: var(--wc-text-xs);
        font-weight: 400;
        line-height: 1.4;
        color: var(--dsw-alias-label-tertiary);
        white-space: normal;
      }
      .discovered-connect {
        width: 100%;
        min-height: 34px;
        padding: 6px 12px;
        border-radius: var(--dsw-radius-sm);
        font-size: var(--wc-text-sm);
      }
      .discovered-actions {
        display: flex;
      }
      .discovered-options {
        display: flex;
        flex-direction: column;
        gap: 7px;
      }
      .discovered-fields {
        display: grid;
        grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
        gap: 8px;
      }
      .discovered-field {
        display: flex;
        flex-direction: column;
        gap: 4px;
        min-width: 0;
      }
      .discovered-field-label {
        color: var(--dsw-alias-label-tertiary);
        font-size: var(--wc-text-xs);
        font-weight: 500;
        letter-spacing: 0.02em;
      }
      .discovered-workspace-select {
        width: 100%;
        min-height: 32px;
        padding: 5px 24px 5px 9px;
        appearance: none;
        border: 1px solid var(--dsw-alias-border-l3);
        border-radius: var(--dsw-radius-sm);
        background-color: var(--dsw-specific-input-major);
        background-image:
          linear-gradient(45deg, transparent 50%, var(--dsw-alias-label-tertiary) 50%),
          linear-gradient(135deg, var(--dsw-alias-label-tertiary) 50%, transparent 50%);
        background-position: calc(100% - 13px) 13px, calc(100% - 8px) 13px;
        background-size: 5px 5px, 5px 5px;
        background-repeat: no-repeat;
        color: var(--dsw-alias-label-primary);
        font-family: inherit;
        font-size: var(--wc-text-xs);
        line-height: 1.4;
        cursor: pointer;
        transition: border-color var(--wc-dur-fast) ease-out, background-color var(--wc-dur-fast) ease-out;
      }
      .discovered-workspace-select:hover {
        border-color: var(--dsw-alias-border-l2);
        background-color: var(--dsw-specific-selector);
      }
      .discovered-workspace-select option {
        background: var(--dsw-specific-input-major);
        color: var(--dsw-alias-label-primary);
      }
      .discovered-role-description {
        margin: 0;
        color: var(--dsw-alias-label-tertiary);
        font-size: var(--wc-text-xs);
        line-height: 1.5;
        display: -webkit-box;
        -webkit-line-clamp: 2;
        -webkit-box-orient: vertical;
        overflow: hidden;
      }
      .inline-status {
        margin: 0;
        color: var(--dsw-alias-label-tertiary);
        font-size: var(--wc-text-xs);
        line-height: 1.4;
      }
      .inline-status:empty {
        display: none;
      }
      .brand-emphasis {
        color: var(--wc-accent);
        font-weight: 600;
      }
      .hidden {
        display: none;
      }
      [hidden] {
        display: none !important;
      }
      p {
        margin: 0;
        font-size: var(--wc-text-sm);
        line-height: 1.5;
        color: var(--dsw-alias-label-secondary);
      }
      a[href]:focus-visible,
      button:focus-visible,
      input:focus-visible,
      select:focus-visible {
        outline: 2px solid var(--wc-focus-ring);
        outline-offset: 2px;
      }
      .checkbox-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        font-size: var(--wc-text-sm);
        min-height: 40px;
        margin-bottom: 0;
        color: var(--dsw-alias-label-primary);
        border-bottom: 1px solid var(--wc-border);
      }
      .checkbox-row:last-child {
        border-bottom: none;
      }
      .session-setting-last {
        border-bottom: none;
      }
      .disclosure-button {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        width: 100%;
        min-height: 38px;
        padding: 0;
        border: none;
        border-top: 1px solid var(--wc-border);
        background: transparent;
        color: var(--dsw-alias-label-secondary);
        cursor: pointer;
        font: inherit;
        font-size: var(--wc-text-sm);
        text-align: left;
        transition: color var(--wc-dur-fast) ease-out;
      }
      .disclosure-button:hover {
        color: var(--dsw-alias-label-primary);
      }
      .disclosure-caret {
        flex: none;
        width: 6px;
        height: 6px;
        margin-right: 3px;
        border-right: 1.5px solid currentColor;
        border-bottom: 1.5px solid currentColor;
        transform: rotate(45deg);
        transition: transform var(--wc-dur-fast) ease;
      }
      .disclosure-button[aria-expanded="true"] .disclosure-caret {
        margin-top: 5px;
        transform: rotate(225deg);
      }
`;
