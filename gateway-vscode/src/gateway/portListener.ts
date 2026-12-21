import type express from 'express';
import type { Server as HttpServer } from 'http';
import { BRIDGE_PORT_RANGE_END, BRIDGE_PORT_RANGE_START } from '@webcode/shared';

import type { GatewayRuntimeTraceSink } from './runtimeTrace';
import type { GatewayConfig, StartResult } from './types';

/**
 * The browser bridge content scripts only match the loopback port window
 * 34567-34576, so the gateway scans at most this many consecutive ports
 * starting from the configured one. Landing outside the window leaves the
 * bridge page without an injected extension.
 */
const MAX_PORT_RETRY_ATTEMPTS = BRIDGE_PORT_RANGE_END - BRIDGE_PORT_RANGE_START + 1;

/** Transient status-bar success hint shown after the gateway binds a port. */
const STATUS_BAR_MESSAGE_TIMEOUT_MS = 5000;

export type PortListenerDeps = {
    app: express.Express;
    config: GatewayConfig;
    log: (message: string) => void;
    trace: GatewayRuntimeTraceSink;
    /** Host status-bar notification (VS Code: window.setStatusBarMessage). */
    setStatusBarMessage: (message: string, timeoutMs: number) => void;
    onBound: (port: number, server: HttpServer) => void;
};

/**
 * Binds the gateway to the first free port, preferring the port this workspace
 * used last and walking upward inside the bridge-supported window. Extracted
 * from GatewayManager so the manager file keeps room for lifecycle logic; the
 * binding policy itself is unchanged.
 */
export function listenOnAvailablePort(deps: PortListenerDeps): Promise<StartResult> {
    const { app, config, log, trace, setStatusBarMessage, onBound } = deps;

    return new Promise<StartResult>((resolve, reject) => {
        const tryListen = (currentPort: number, attempt: number) => {
            if (attempt >= MAX_PORT_RETRY_ATTEMPTS) {
                reject(new Error('No ports available'));
                return;
            }

            const server = app.listen(currentPort, '127.0.0.1', () => {
                // With port 0 the OS picks the port, so the requested number is
                // not the bound one. Every downstream consumer (status bar,
                // trace, StartResult, onBound) must see the resolved port.
                const boundPort = readBoundPort(server, currentPort);
                onBound(boundPort, server);
                log(`🌐 Gateway running on http://127.0.0.1:${boundPort}`);
                if (boundPort < BRIDGE_PORT_RANGE_START || boundPort > BRIDGE_PORT_RANGE_END) {
                    log(`⚠️ Port ${boundPort} is outside the browser bridge supported range ${BRIDGE_PORT_RANGE_START}-${BRIDGE_PORT_RANGE_END}. The browser extension will not inject on this port; check the webcodeGateway.port setting.`);
                }
                trace({
                    event: 'gateway_started',
                    status: 'success',
                    details: { port: boundPort }
                });
                setStatusBarMessage(`MCP Gateway: On (${boundPort})`, STATUS_BAR_MESSAGE_TIMEOUT_MS);
                resolve({ port: boundPort });
            });

            server.on('error', (e: NodeJS.ErrnoException) => {
                if (e.code === 'EADDRINUSE') {
                    // Fix: Prevent infinite loop if preferredPort equals config.port
                    if (config.preferredPort && currentPort === config.preferredPort && currentPort !== config.port) {
                        log(`⚠️ Preferred port ${currentPort} busy. Falling back to default range.`);
                        tryListen(config.port, 0);
                    } else {
                        tryListen(currentPort + 1, attempt + 1);
                    }
                } else {
                    reject(e);
                }
            });
        };

        // A configured port of 0 asks the OS for any free port. There is no
        // preferred port to try first and no adjacent port to scan on failure,
        // so the request goes straight to the kernel.
        if (config.port === 0) {
            tryListen(0, 0);
            return;
        }

        if (config.preferredPort && config.preferredPort !== config.port) {
            tryListen(config.preferredPort, 0);
        } else {
            tryListen(config.port, 0);
        }
    });
}

/**
 * A managed headless process is spawned with an explicit WEBCODE_PORT
 * allocated by its gatekeeper. Do not let a stale persisted lastPort move the
 * listener to a different port: the spawning manager polls the allocated port,
 * times out, and terminates a healthy gateway. Only a process started without
 * an explicit port may still reuse its persisted last port.
 */
export function resolveHeadlessPreferredPort(
    explicitPort: string | undefined,
    persistedLastPort: number | undefined
): number | undefined {
    if (explicitPort !== undefined && explicitPort.trim() !== '') {
        return undefined;
    }
    return typeof persistedLastPort === 'number' ? persistedLastPort : undefined;
}

function readBoundPort(server: HttpServer, requestedPort: number): number {
    const address = server.address();
    return address !== null && typeof address === 'object' ? address.port : requestedPort;
}
