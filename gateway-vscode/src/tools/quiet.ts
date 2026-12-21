/**
 * Shared model-facing schema for the optional `quiet` flag on side-effecting
 * tools. The flag is tool-level (not an envelope field); read and terminal
 * tools deliberately do not expose it.
 */
export const QUIET_PARAMETER_DESCRIPTION = [
    'When true, a successful call returns only a one-line OK confirmation with a count or exit code;',
    'full output is still returned on failure.',
    'Recommended for deterministic operations whose output you do not need',
    '(builds, git commits, deletes, validation scripts that exit 0/1).',
    'Do not use for commands whose output you need to read (search, diagnostics, file reads).',
    'edit_file ignores quiet when dryRun is true.'
].join(' ');

export const QUIET_INPUT_PROPERTY = {
    type: 'boolean',
    default: false,
    description: QUIET_PARAMETER_DESCRIPTION
} as const;
