import type { Client } from '@modelcontextprotocol/sdk/client/index.js';

import type { GatewayHostServices } from '../host/types';
import type { ResolvedAiSiteConfig } from '../platforms';
import type { ToolDefinition } from '../tools';
import type { GatewayEventStream } from './eventStream';
import type { GatewayRuntimeTraceSink } from './runtimeTrace';
import type { SessionOptionCatalog } from './sessionOptions';

export interface ServerConfig {
    type?: 'stdio' | 'sse' | 'http';
    command?: string;
    args?: string[];
    url?: string;
    headers?: Record<string, string>;
    env?: Record<string, string>;
    disabled?: boolean;
    /**
     * Per-request deadline in milliseconds for tools/call on this server. The
     * MCP SDK applies its own DEFAULT_REQUEST_TIMEOUT_MSEC (60000 ms) when a
     * request carries no timeout, so 60000 keeps the existing behavior while
     * allowing long-running servers to opt out of that implicit cap.
     */
    toolTimeoutMs?: number;
}

export interface GatewayConfig {
    port: number;
    idleTimeoutMs: number;
    preferredPort?: number;
    mcpServers: Record<string, ServerConfig>;
    allowedOrigins: string[];
    aiSites?: ResolvedAiSiteConfig[];
    skillDirectories?: string[];
    commandShellPath?: string;
    commandAllowedRoots?: string[];
    /** Deadline for one gateway-handled tool call in milliseconds; 0 disables it. */
    toolCallMs?: number;
    /** Default deadline for `execute_command` in milliseconds. */
    commandExecutionMs?: number;
    /** Ceiling for a model-supplied `execute_command` timeout; 0 disables it. */
    commandExecutionMaxMs?: number;
    /** User rules that hard-block matching commands; they cannot be approved. */
    commandDenyRules?: string[];
    /** When false, `requires_confirmation` commands run without an approval prompt. `blocked` and deny rules still apply. Default true. */
    commandRequireApproval?: boolean;
    /** Rules that exempt matching commands from the approval prompt; substring match, same semantics as deny rules. */
    commandAllowRules?: string[];
    /** Lifetime of a single-use bridge code in milliseconds. */
    bridgeCodeTtlMs?: number;
    /** Lifetime of a command approval challenge and grant in milliseconds. */
    approvalTtlMs?: number;
    /** Browser-side request deadline in milliseconds; 0 disables it. */
    bridgeRequestMs?: number;
    /** How long a launch waits for the isolated browser bridge process. */
    browserLaunchWaitMs?: number;
    /**
     * Minutes of gateway silence after which one browser session is swept.
     * 0 disables per-session expiry. Falls back to the documented default
     * when unset.
     */
    sessionIdleTimeoutMinutes?: number;
    /** How long a queued writer waits for the write lock before a retryable error. */
    writeLockTimeoutMs?: number;
    /**
     * Default mount scope when a pairing request omits workspace ids.
     * `primary` (default) binds only the primary root; `all` binds every
     * licensed root (guard against legacy popups that cannot pick a root).
     */
    mountDefault?: 'primary' | 'all';
}

export interface StartResult {
    port: number;
    /** Identity of this gateway start; changes on every start/restart. */
    instanceId?: string;
    /** ISO timestamp of this start, mirrored by `/v1/status`. */
    startedAt?: string;
}

/**
 * Minimal contract the extension fulfils with a persisted token source. The
 * gateway only needs a value and an optional rotation hook, which keeps the
 * storage strategy (SecretStorage, derived, in-memory) out of this layer.
 */
export type BridgeSessionTokenProvider = {
    get(): Promise<string>;
    rotate?: () => Promise<string>;
};

export type ConnectedClient = {
    id: string;
    client: Client;
};

export type RemoteToolRoute = {
    client: Client;
    definition: ToolDefinition;
    serverId: string;
    toolName: string;
    /** Deadline passed to tools/call; undefined keeps the MCP SDK default. */
    toolTimeoutMs?: number;
    /**
     * Argument names holding workspace-relative paths. Resolved once when the
     * server is connected, so a new third-party path tool only has to declare
     * the schema format instead of being added to a gateway allowlist.
     */
    pathArguments?: readonly string[];
};

export type GatewayLogger = (message: string) => void;
export type GatewayErrorLogger = (message: string, err?: unknown) => void;

export interface GatewayLifecycleOptions {
    /**
     * Deactivate path only: skip the MCP client shutdown handshake so the whole
     * stop stays inside the extension-host teardown budget.
     */
    fast?: boolean;
    /**
     * Keep the browser bridge sessions (and pending launch codes) across this
     * stop/start cycle. Used by hot configuration reloads so connected browser
     * tabs keep working with the tokens they already hold. Cold starts and cold
     * configuration changes always revoke the sessions.
     */
    preserveBridgeSession?: boolean;
    /**
     * Why this stop happened; recorded in the `gateway/stopped` event stream
     * entry so the dsh-side store can distinguish idle auto-stop from a
     * deliberate shutdown.
     */
    reason?: GatewayStopReason;
}

export type GatewayStopReason = 'idle' | 'signal' | 'deactivate' | 'reload' | 'unknown';

/**
 * Optional GatewayManager constructor wiring. `host` carries the host
 * capability services (host/types.ts); when omitted the inert defaults apply,
 * which reproduce the pre-A0 unit-test environment (empty workspace, default
 * configuration, declined pairing, no terminal host).
 */
export interface GatewayManagerHooks {
    onAutoStop?: (idleTimeoutMs: number) => void;
    traceSink?: GatewayRuntimeTraceSink;
    host?: GatewayHostServices;
    /**
     * S4 event stream (dsh host only): tool/pairing/session lifecycle events are
     * emitted here. Omitted in the VS Code host, which keeps its audit log.
     */
    eventStream?: GatewayEventStream;
    /**
     * Fix this process's gateway instance id instead of minting one per start.
     * The dsh headless assembly passes it so the S4 event stream and the gateway
     * share one id; the VS Code host leaves it unset (a start is a new instance).
     */
    gatewayInstanceId?: string;
    /** Shared secret for the DSH plugin's loopback session-state hot-update POST. */
    sessionControlToken?: string;
    /** Applies a validated live workspace/role catalog without restarting the gateway. */
    applySessionState?: (state: {
        roots: string[];
        sessionOptions: SessionOptionCatalog | undefined;
    }) => void;
}
