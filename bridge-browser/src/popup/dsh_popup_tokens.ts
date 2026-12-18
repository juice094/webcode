/**
 * Popup-only DSH-aligned token layer.
 *
 * Values mirror the installed DSH theme's semantic aliases
 * (`@deepseek-ai/dsh-client-ui-theme/src/styles/design-platform.css`) and are
 * scoped to the extension popup so the gateway page, approval dialog and
 * in-page overlays keep their existing surfaces unchanged. The open `--wc-*`
 * names are aliases consumed by the shared popup/panel rules; new popup layout
 * can read the DSH names directly.
 */

const DSH_LIGHT_TOKENS = `
  --dsw-alias-bg-base: rgb(255, 255, 255);
  --dsw-alias-bg-layer-1: rgb(255, 255, 255);
  --dsw-alias-bg-layer-2: rgb(255, 255, 255);
  --dsw-alias-border-l2: rgba(0, 0, 0, 0.1);
  --dsw-alias-border-l3: rgba(0, 0, 0, 0.12);
  --dsw-alias-label-primary: rgb(15, 17, 21);
  --dsw-alias-label-secondary: rgb(97, 102, 107);
  --dsw-alias-label-tertiary: rgb(129, 133, 140);
  --dsw-alias-label-primary-foreground: rgb(255, 255, 255);
  --dsw-alias-button-primary-fill: rgb(15, 17, 21);
  --dsw-alias-button-primary-hover: rgb(67, 69, 74);
  --dsw-alias-button-info-fill: rgb(65, 118, 230);
  --dsw-alias-card-fill: rgb(250, 250, 250);
  --dsw-alias-interactive-bg-hover: rgba(38, 49, 72, 0.06);
  --dsw-alias-interactive-bg-hover-solid: rgb(241, 243, 245);
  --dsw-alias-state-error-secondary: rgb(236, 19, 19);
  --dsw-alias-state-warn-primary: rgb(221, 134, 41);
  --dsw-alias-state-success-secondary: rgb(34, 197, 94);
  --dsw-specific-input-major: rgb(255, 255, 255);
  --dsw-specific-selector: rgb(249, 250, 251);
  --dsw-radius-sm: 8px;
  --dsw-radius-md: 12px;
  --dsw-radius-lg: 16px;
  --dsw-radius-xl: 20px;
`;

const DSH_DARK_TOKENS = `
  --dsw-alias-bg-base: rgb(21, 21, 23);
  --dsw-alias-bg-layer-1: rgb(35, 35, 36);
  --dsw-alias-bg-layer-2: rgb(44, 44, 46);
  --dsw-alias-border-l2: rgba(255, 255, 255, 0.12);
  --dsw-alias-border-l3: rgba(255, 255, 255, 0.16);
  --dsw-alias-label-primary: rgb(249, 250, 251);
  --dsw-alias-label-secondary: rgb(207, 211, 214);
  --dsw-alias-label-tertiary: rgb(173, 178, 184);
  --dsw-alias-label-primary-foreground: rgb(15, 17, 21);
  --dsw-alias-button-primary-fill: rgb(249, 250, 251);
  --dsw-alias-button-primary-hover: rgb(235, 238, 242);
  --dsw-alias-button-info-fill: rgb(122, 170, 255);
  --dsw-alias-card-fill: rgb(33, 33, 35);
  --dsw-alias-interactive-bg-hover: rgba(255, 255, 255, 0.08);
  --dsw-alias-interactive-bg-hover-solid: rgb(53, 54, 56);
  --dsw-alias-state-error-secondary: rgb(242, 90, 90);
  --dsw-alias-state-warn-primary: rgb(247, 173, 49);
  --dsw-alias-state-success-secondary: rgb(78, 209, 126);
  --dsw-specific-input-major: rgb(44, 44, 46);
  --dsw-specific-selector: rgb(53, 54, 56);
  --dsw-radius-sm: 8px;
  --dsw-radius-md: 12px;
  --dsw-radius-lg: 16px;
  --dsw-radius-xl: 20px;
`;

const WC_ALIASES = `
  --wc-surface: var(--dsw-alias-bg-base);
  --wc-surface-raised: var(--dsw-alias-bg-layer-1);
  --wc-on-surface: var(--dsw-alias-label-primary);
  --wc-on-surface-muted: var(--dsw-alias-label-tertiary);
  --wc-border: var(--dsw-alias-border-l2);
  --wc-accent: var(--dsw-alias-button-info-fill);
  --wc-on-accent: var(--dsw-alias-label-primary-foreground);
  --wc-on-filled: var(--dsw-alias-label-primary-foreground);
  --wc-danger: var(--dsw-alias-state-error-secondary);
  --wc-success: var(--dsw-alias-state-success-secondary);
  --wc-warning: var(--dsw-alias-state-warn-primary);
  --wc-focus-ring: var(--dsw-alias-button-info-fill);
  --wc-radius-sm: var(--dsw-radius-sm);
  --wc-radius-md: var(--dsw-radius-md);
  --wc-radius-lg: var(--dsw-radius-lg);
  --wc-dur-fast: 100ms;
  --wc-dur-base: 200ms;
`;

export const DSH_POPUP_TOKENS = `
  :root {
    color-scheme: light;
    ${DSH_LIGHT_TOKENS}
    ${WC_ALIASES}
  }

  :root[data-theme="dark"] {
    color-scheme: dark;
    ${DSH_DARK_TOKENS}
  }

  @media (prefers-color-scheme: dark) {
    :root:not([data-theme="light"]) {
      color-scheme: dark;
      ${DSH_DARK_TOKENS}
    }
  }
`;
