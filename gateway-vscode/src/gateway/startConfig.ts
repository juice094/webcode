import { getConfiguredAiSites, type AISiteConfig, type ResolvedAiSiteConfig } from '../platforms';
import { filterCustomServers, type BuiltinServerConfig } from '../extension/customServers';
import { resolveCommandAllowedRoots } from '../extension/commandAllowedRoots';
import { resolveCommandDenyRules } from '../extension/commandDenyRules';
import { resolveCommandAllowRules } from '../extension/commandAllowRules';
import type { ConfigStore } from '../host/types';
import { resolveIdleTimeoutMs, resolveSessionIdleTimeoutMinutes } from './idleTimeout';
import {
    resolveApprovalTtlSeconds,
    resolveBridgeCodeTtlSeconds,
    resolveBridgeRequestMs,
    resolveBrowserLaunchWaitMs,
    resolveCommandExecutionMaxMs,
    resolveCommandExecutionMs,
    resolveToolCallMs,
    resolveWriteLockTimeoutMs
} from './timeouts';
import type { GatewayConfig } from './types';

export interface GatewayStartConfigOptions {
    workspaceRoot: string;
    output: { appendLine(line: string): void };
}

export type SharedGatewayStartConfig = Omit<GatewayConfig, 'port' | 'preferredPort' | 'mountDefault'>;

function readStringArray(value: unknown): string[] {
    return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : [];
}

function readServerMap(value: unknown): Record<string, BuiltinServerConfig> {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
        ? value as Record<string, BuiltinServerConfig>
        : {};
}

function readSiteArray(value: unknown): AISiteConfig[] | undefined {
    return Array.isArray(value)
        ? value.filter((entry): entry is AISiteConfig => entry !== null && typeof entry === 'object')
        : undefined;
}

function buildAllowedOrigins(aiSites: readonly ResolvedAiSiteConfig[]): string[] {
    return aiSites.map(site => {
        try {
            return new URL(site.address).origin;
        } catch {
            return '';
        }
    }).filter(origin => origin !== '');
}

/**
 * Shared user-settings assembly for both the VS Code host and the headless DSH
 * host. Keeping every `webcodeGateway` key in one place prevents the headless
 * runtime from silently dropping custom sites, MCP servers, skills, command
 * rules, or deadlines when configuration comes from `WEBCODE_CONFIG`.
 */
export function resolveGatewayStartConfig(
    config: ConfigStore,
    options: GatewayStartConfigOptions
): SharedGatewayStartConfig {
    const aiSites = getConfiguredAiSites(readSiteArray(config.get<unknown>('aiSites')));
    const trimmedShellPath = config.get<string>('commandShell.path')?.trim();
    const commandShellPath = trimmedShellPath === '' ? undefined : trimmedShellPath;

    return {
        idleTimeoutMs: resolveIdleTimeoutMs(config.get<number>('idleTimeoutMinutes')),
        sessionIdleTimeoutMinutes: resolveSessionIdleTimeoutMinutes(config.get<number>('sessionIdleTimeoutMinutes')),
        writeLockTimeoutMs: resolveWriteLockTimeoutMs(config.get<number>('writeLockTimeoutMs')),
        mcpServers: filterCustomServers(readServerMap(config.get<unknown>('servers')), options.output),
        skillDirectories: readStringArray(config.get<unknown>('skillDirectories')),
        aiSites,
        allowedOrigins: buildAllowedOrigins(aiSites),
        commandShellPath,
        commandAllowedRoots: resolveCommandAllowedRoots(
            readStringArray(config.get<unknown>('command.allowedRoots')),
            options.workspaceRoot,
            options.output
        ),
        commandDenyRules: resolveCommandDenyRules(config.get<unknown>('command.denyRules'), options.output),
        commandAllowRules: resolveCommandAllowRules(config.get<unknown>('command.allowRules'), options.output),
        commandRequireApproval: config.get<boolean>('command.requireApproval') ?? true,
        approvalTtlMs: resolveApprovalTtlSeconds(config.get<number>('timeouts.approvalTtlSeconds')) * 1000,
        bridgeCodeTtlMs: resolveBridgeCodeTtlSeconds(config.get<number>('timeouts.bridgeCodeTtlSeconds')) * 1000,
        bridgeRequestMs: resolveBridgeRequestMs(config.get<number>('timeouts.bridgeRequestMs')),
        browserLaunchWaitMs: resolveBrowserLaunchWaitMs(config.get<number>('timeouts.browserLaunchWaitMs')),
        commandExecutionMs: resolveCommandExecutionMs(config.get<number>('timeouts.commandExecutionMs')),
        commandExecutionMaxMs: resolveCommandExecutionMaxMs(config.get<number>('timeouts.commandExecutionMaxMs')),
        toolCallMs: resolveToolCallMs(config.get<number>('timeouts.toolCallMs'))
    };
}
