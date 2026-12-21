import type { GatewayConfig } from './types';

/**
 * Resolves the command-related slice of the gateway config into the flat field
 * shape the manager stores. Kept outside the manager so the class stays under
 * the file length budget; apply with `Object.assign(this, resolveCommandConfig(config))`.
 */
export function resolveCommandConfig(config: GatewayConfig): {
    commandShellPath: string | undefined;
    commandAllowedRoots: string[];
    commandDenyRules: string[];
    commandAllowRules: string[];
    commandRequireApproval: boolean;
} {
    const commandShellPath = config.commandShellPath?.trim();
    return {
        commandShellPath: commandShellPath === '' ? undefined : commandShellPath,
        commandAllowedRoots: config.commandAllowedRoots ?? [],
        commandDenyRules: config.commandDenyRules ?? [],
        commandAllowRules: config.commandAllowRules ?? [],
        commandRequireApproval: config.commandRequireApproval ?? true
    };
}

/**
 * Reads `command.requireApproval` from the headless WEBCODE_CONFIG object.
 * Defaults to true (approval prompts enabled) unless explicitly set to false.
 */
export function resolveHeadlessCommandRequireApproval(configValues: Record<string, unknown>): boolean {
    const section = configValues.command;
    if (section === null || typeof section !== 'object' || Array.isArray(section)) {
        return true;
    }
    return (section as Record<string, unknown>).requireApproval !== false;
}
