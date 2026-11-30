import type { ToolExecutionContext, ToolResult } from './types';
import { errorResult } from './result';

/** Model-facing refusal when the gateway host has no terminal capability. */
export const TERMINAL_CAPABILITY_UNAVAILABLE_MESSAGE =
    'Terminal capability is not available in this gateway host.';

/**
 * Guard for terminal tools (run_in_terminal, terminal_session): when the host
 * reports no terminal capability the tools are already filtered out of the
 * tool snapshot; this is the backstop for direct calls. Returns the refusal
 * result, or null when the tool may proceed.
 */
export function terminalCapabilityUnavailable(context: ToolExecutionContext): ToolResult | null {
    return context.terminalAvailable === false
        ? errorResult(TERMINAL_CAPABILITY_UNAVAILABLE_MESSAGE)
        : null;
}
