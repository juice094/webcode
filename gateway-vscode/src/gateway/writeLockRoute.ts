import type { Response } from 'express';

import type { ToolExecutionContext } from '../tools';
import { getContextWorkspaceRoots, resolveWriteLockRoot } from '../tools/workspacePath';
import {
    isWriteLockedTool,
    WRITE_LOCK_REVOKED_TEXT,
    WRITE_LOCK_TIMEOUT_TEXT,
    type WriteLockAcquireResult
} from './writeLock';
import type { ToolCallHandlerOptions } from './toolCallRoute';
import {
    rejectToolCallResult,
    sendToolError,
    type ParsedToolCallRequest
} from './toolCallExecution';
import type { GatewayLogger } from './types';

const HTTP_LOCKED_STATUS = 423;
const HTTP_FORBIDDEN_STATUS = 403;

export type WriteLockedRunInput = {
    callId: string;
    context?: ToolExecutionContext;
    controller: AbortController;
    options: ToolCallHandlerOptions;
    request: ParsedToolCallRequest;
    res: Response;
    sessionToken: string | undefined;
    toolStart: number;
};

/**
 * Serializes mutating tool calls per target workspace root. Runs inside
 * runGated right before execution: reads and third-party MCP tools pass
 * straight through; same-root writers queue FIFO while other roots proceed.
 */
export async function runWriteLocked(input: WriteLockedRunInput, execute: () => Promise<void>): Promise<void> {
    const { controller, options, request, sessionToken } = input;
    const lock = options.writeLock;
    if (!lock || !isWriteLockedTool(request.name) || !sessionToken) {
        await execute();
        return;
    }

    const targetRoot = await resolveTargetRoot(input);
    if (!targetRoot) {
        await execute();
        return;
    }

    const result = await lock.acquire(targetRoot, sessionToken, controller.signal);
    if (result.status !== 'acquired') {
        reportLockFailure(input, result);
        return;
    }

    try {
        if (!controller.signal.aborted) {
            await execute();
        }
    } finally {
        lock.release(targetRoot, sessionToken);
    }
}

function resolveTargetRoot(input: WriteLockedRunInput): Promise<string | null> {
    const { context, options, request } = input;
    const workspaceRoots = context ? getContextWorkspaceRoots(context) : options.getWorkspaceRoot();
    const fallbackRoot = context?.workspaceRoot ?? options.getWorkspaceRoot();
    return resolveWriteLockRoot(workspaceRoots, request.name, request.args, fallbackRoot);
}

function reportLockFailure(
    input: WriteLockedRunInput,
    result: Exclude<WriteLockAcquireResult, { status: 'acquired' }>
): void {
    const { callId, options, request, res, toolStart } = input;
    const call = { callId, toolName: request.name, toolStart };
    if (result.status === 'timeout') {
        logTimeout(options.log, request.name, result);
        rejectToolCallResult(options.onToolCallResult, call, 'rejected', 'write-lock-timeout');
        sendToolError(res, HTTP_LOCKED_STATUS, WRITE_LOCK_TIMEOUT_TEXT);
        return;
    }
    if (result.status === 'revoked') {
        rejectToolCallResult(options.onToolCallResult, call, 'rejected', 'write-lock-revoked');
        sendToolError(res, HTTP_FORBIDDEN_STATUS, WRITE_LOCK_REVOKED_TEXT);
        return;
    }
    rejectToolCallResult(options.onToolCallResult, call, 'cancelled');
}

function logTimeout(
    log: GatewayLogger,
    toolName: string,
    result: { holderRef: string | null; waitMs: number }
): void {
    log(
        `   ⏳ Write lock wait timed out for ${toolName} ` +
        `(holder=${result.holderRef ?? 'none'}, waited ${result.waitMs}ms).`
    );
}
