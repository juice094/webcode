import type { LocalTool } from './types';
import { errorResult, textResult } from './result';
import { atomicWriteFile } from './filesystemUtils';
import { WORKSPACE_FILE_PATH_DESCRIPTION, getContextWorkspaceRoots, resolveWorkspaceRelativePath } from './workspacePath';
import { assessSensitiveFileRisk, getSensitiveFileApprovalError } from '../servers/sensitivePathPolicy';
import { QUIET_INPUT_PROPERTY } from './quiet';

export const writeFileTool: LocalTool = {
    serverId: 'internal',
    definition: {
        name: 'write_file',
        description: 'Create or completely overwrite a UTF-8 text file inside the current workspace. ' +
            'Parent directories are created automatically if they do not exist. ' +
            'If prior read_file output included line numbers such as "12: code", do not include those line number prefixes in the written content.',
        inputSchema: {
            type: 'object',
            properties: {
                path: { type: 'string', description: WORKSPACE_FILE_PATH_DESCRIPTION },
                content: {
                    type: 'string',
                    description: 'Complete file content to write. Do not include read_file line number prefixes as file content.'
                },
                quiet: QUIET_INPUT_PROPERTY
            },
            required: ['path', 'content']
        },
        annotations: { readOnlyHint: false, idempotentHint: true, destructiveHint: true }
    },
    assessRisk: (args) => Promise.resolve(assessSensitiveFileRisk('write_file', args)),
    async execute(args, context) {
        const risk = assessSensitiveFileRisk('write_file', args);
        if (getSensitiveFileApprovalError(risk, context.approvedCommandFingerprint)) { return errorResult(`Approval Required: ${risk.assessment.reasons.join(' ')}`); }

        const filePath = (await resolveWorkspaceRelativePath(getContextWorkspaceRoots(context), args.path, {
            forWrite: true,
            createParentDirectories: true
        })).absolutePath;
        await atomicWriteFile(filePath, String(args.content));
        return textResult(`Successfully wrote ${String(args.path)}`);
    }
};
