import {
    spawn,
    execFile,
    type ChildProcess
} from 'node:child_process';

import { EventEmitter } from 'node:events';
import * as path from 'node:path';
import { promisify } from 'node:util';

import {
    type RuntimeProcess,
    type RuntimeProject,
    type RuntimeStatus
} from './runtimeTypes';

const execFileAsync = promisify(execFile);

const STOP_TIMEOUT_MS = 8000;
const HEALTH_CHECK_INTERVAL_MS = 1000;
const HEALTH_CHECK_TIMEOUT_MS = 60_000;
const HEALTH_CHECK_REQUEST_TIMEOUT_MS = 3000;

export interface RuntimeLogEvent {
    projectId: string;
    projectName: string;
    stream: 'stdout' | 'stderr' | 'system';
    message: string;
    timestamp: Date;
}

export interface RuntimeStatusEvent {
    projectId: string;
    projectName: string;
    previousStatus?: RuntimeStatus;
    status: RuntimeStatus;
    pid?: number;
    exitCode?: number | null;
    error?: string;
}

export interface RuntimeStopResult {
    projectId: string;
    projectName: string;
    success: boolean;
    message: string;
}

interface ManagedProcess {
    project: RuntimeProject;
    child: ChildProcess;
    status: RuntimeStatus;

    exitCode?: number | null;
    error?: string;

    stopRequested: boolean;
    closed: boolean;
    closePromise: Promise<void>;

    healthCheckUrl?: string;
    healthCheckTimer?: ReturnType<typeof setTimeout>;
    healthCheckStartedAt?: number;
    healthCheckInProgress: boolean;
    healthCheckController?: AbortController;

    launchError?: Error;
}

export class ProcessManager extends EventEmitter {
    private readonly processes = new Map<string, ManagedProcess>();

    private readonly startOperations = new Map<
        string,
        Promise<void>
    >();

    private readonly stopOperations = new Map<
        string,
        Promise<void>
    >();

    private disposed = false;

    // --------------------------------------------------
    // Process queries
    // --------------------------------------------------

    public getProcesses(): RuntimeProcess[] {
        return Array.from(this.processes.values()).map(
            managed => this.toRuntimeProcess(managed)
        );
    }

    public getProcess(
        projectId: string
    ): RuntimeProcess | undefined {
        const managed = this.processes.get(projectId);

        return managed
            ? this.toRuntimeProcess(managed)
            : undefined;
    }

    // --------------------------------------------------
    // Start process
    // --------------------------------------------------

    /**
     * Starts a runtime process.
     *
     * Resolves once the process launcher has been configured.
     * Application readiness is reported separately through status events.
     */
    public async start(
        project: RuntimeProject,
        healthCheckUrl?: string
    ): Promise<void> {
        if (this.disposed) {
            throw new Error(
                'The ProcessManager has been disposed and cannot start new processes.'
            );
        }

        // Prevent a new start from racing with an existing stop.
        const pendingStop = this.stopOperations.get(project.id);

        if (pendingStop) {
            await pendingStop;
        }

        // Multiple requests for the same project share one start operation.
        const pendingStart = this.startOperations.get(project.id);

        if (pendingStart) {
            return pendingStart;
        }

        if (this.disposed) {
            throw new Error(
                'The ProcessManager has been disposed and cannot start new processes.'
            );
        }

        const existing = this.processes.get(project.id);

        if (
            existing &&
            !existing.closed &&
            (
                existing.status === 'starting' ||
                existing.status === 'checking' ||
                existing.status === 'running' ||
                existing.status === 'stopping' ||
                existing.status === 'failed'
            )
        ) {
            throw new Error(
                `${project.name} already has a managed process. ` +
                `Current status: ${existing.status}.`
            );
        }

        const operation = this.startInternal(
            project,
            healthCheckUrl
        );

        this.startOperations.set(project.id, operation);

        try {
            await operation;
        } finally {
            if (
                this.startOperations.get(project.id) === operation
            ) {
                this.startOperations.delete(project.id);
            }
        }
    }

    private async startInternal(
        project: RuntimeProject,
        healthCheckUrl?: string
    ): Promise<void> {
        this.validateCommand(project);

        if (healthCheckUrl) {
            this.validateHealthCheckUrl(
                project.name,
                healthCheckUrl
            );
        }

        const {
            executable,
            args,
            cwd
        } = project.startCommand;

        const isWindowsScript =
            process.platform === 'win32' &&
            /\.(cmd|bat)$/i.test(executable);

        const child = spawn(executable, args, {
            cwd,
            shell: isWindowsScript,
            windowsHide: true,
            stdio: ['ignore', 'pipe', 'pipe'],
            env: process.env
        });

        let resolveClose!: () => void;

        const closePromise = new Promise<void>(resolve => {
            resolveClose = resolve;
        });

        const managed: ManagedProcess = {
            project,
            child,
            status: 'starting',

            stopRequested: false,
            closed: false,
            closePromise,

            healthCheckUrl,
            healthCheckInProgress: false
        };

        // Register the process before handling lifecycle events.
        this.processes.set(project.id, managed);

        child.stdout?.setEncoding('utf8');
        child.stderr?.setEncoding('utf8');

        child.stdout?.on(
            'data',
            (chunk: string | Buffer) => {
                this.emitLog(
                    managed,
                    'stdout',
                    chunk.toString()
                );
            }
        );

        child.stderr?.on(
            'data',
            (chunk: string | Buffer) => {
                this.emitLog(
                    managed,
                    'stderr',
                    chunk.toString()
                );
            }
        );

        child.on('spawn', () => {
            if (
                managed.stopRequested ||
                managed.closed
            ) {
                return;
            }

            this.emitLog(
                managed,
                'system',
                `Launcher started successfully (PID: ${child.pid ?? 'unknown'}).`
            );

            if (managed.healthCheckUrl) {
                managed.healthCheckStartedAt = Date.now();

                this.emitLog(
                    managed,
                    'system',
                    `Checking application readiness at ${managed.healthCheckUrl}.`
                );

                this.emitStatus(managed, 'checking');

                void this.checkApplicationReadiness(managed);
                return;
            }

            this.emitLog(
                managed,
                'system',
                'No health-check URL was configured. Launcher started; application readiness has not been verified.'
            );

            this.emitStatus(managed, 'running');
        });

        child.on('error', (error: Error) => {
            managed.launchError = error;
            managed.error = error.message;

            this.cancelHealthCheck(managed);

            this.emitLog(
                managed,
                'system',
                `Process launch error: ${error.message}`
            );

            if (!managed.closed) {
                this.emitStatus(
                    managed,
                    'failed',
                    undefined,
                    error.message
                );
            }

            this.emit('managerError', error);
        });

        child.on('close', (code, signal) => {
            managed.closed = true;
            managed.exitCode = code;

            this.cancelHealthCheck(managed);

            // Resolve waiters even if the process exited unexpectedly.
            resolveClose();

            if (managed.stopRequested) {
                this.emitLog(
                    managed,
                    'system',
                    `Launcher closed${signal ? ` (signal: ${signal})` : ''}.`
                );

                this.emitStatus(
                    managed,
                    'stopped',
                    code
                );

                return;
            }

            if (managed.launchError) {
                return;
            }

            // Preserve the original failure explanation.
            if (managed.status === 'failed') {
                this.emitLog(
                    managed,
                    'system',
                    `Launcher closed after failure${signal ? ` (signal: ${signal})` : ''}.`
                );

                return;
            }

            if (code === 0) {
                this.emitLog(
                    managed,
                    'system',
                    'Launcher exited successfully.'
                );

                this.emitStatus(
                    managed,
                    'stopped',
                    code
                );

                return;
            }

            const message = signal
                ? `Launcher terminated by signal ${signal}.`
                : `Launcher exited with code ${code ?? 'unknown'}.`;

            managed.error = message;

            this.emitLog(
                managed,
                'system',
                message
            );

            this.emitStatus(
                managed,
                'failed',
                code,
                message
            );
        });

        // Notify the dashboard that startup has begun.
        this.emitStatus(managed, 'starting');
    }

    // --------------------------------------------------
    // Health-check URL validation
    // --------------------------------------------------

    private validateHealthCheckUrl(
        projectName: string,
        healthCheckUrl: string
    ): void {
        try {
            const parsedUrl = new URL(healthCheckUrl);

            if (
                parsedUrl.protocol !== 'http:' &&
                parsedUrl.protocol !== 'https:'
            ) {
                throw new Error(
                    'Only HTTP and HTTPS URLs are supported.'
                );
            }

            if (!parsedUrl.hostname) {
                throw new Error(
                    'The URL must include a hostname.'
                );
            }
        } catch (error) {
            throw new Error(
                `Invalid health-check URL for ${projectName}: ${
                    error instanceof Error
                        ? error.message
                        : String(error)
                }`
            );
        }
    }

    // --------------------------------------------------
    // Application readiness checks
    // --------------------------------------------------

    /**
 * Checks whether the application is reachable and whether its
 * configured health-check endpoint responds successfully.
 *
 * HTTP 2xx: endpoint check succeeded.
 * HTTP 404: server is reachable, but the requested route is missing.
 * Other HTTP errors: server responded, but readiness is unconfirmed.
 * Network errors: server may still be starting.
 */
private async checkApplicationReadiness(
    managed: ManagedProcess
): Promise<void> {
    if (
        !managed.healthCheckUrl ||
        managed.stopRequested ||
        managed.closed ||
        managed.status !== 'checking'
    ) {
        return;
    }

    if (managed.healthCheckStartedAt === undefined) {
        managed.healthCheckStartedAt = Date.now();
    }

    const elapsed =
        Date.now() - managed.healthCheckStartedAt;

    if (elapsed >= HEALTH_CHECK_TIMEOUT_MS) {
        const message =
            `The application did not pass its readiness check at ` +
            `${managed.healthCheckUrl} within ` +
            `${HEALTH_CHECK_TIMEOUT_MS / 1000} seconds. ` +
            'The launcher is being kept available for inspection.';

        managed.error = message;

        this.emitLog(managed, 'system', message);

        this.emitStatus(
            managed,
            'failed',
            undefined,
            message
        );

        this.cancelHealthCheck(managed);
        return;
    }

    if (managed.healthCheckInProgress) {
        this.scheduleHealthCheck(managed);
        return;
    }

    managed.healthCheckInProgress = true;

    const controller = new AbortController();
    managed.healthCheckController = controller;

    let requestTimeout:
        | ReturnType<typeof setTimeout>
        | undefined;

    try {
        requestTimeout = setTimeout(
            () => controller.abort(),
            HEALTH_CHECK_REQUEST_TIMEOUT_MS
        );

        const response = await fetch(
            managed.healthCheckUrl,
            {
                method: 'GET',
                signal: controller.signal,
                redirect: 'manual'
            }
        );

        const statusCode = response.status;

        if (response.body) {
            void response.body.cancel().catch(() => undefined);
        }

        // Stop checking if the runtime changed state while the request
        // was in progress.
        if (
            managed.stopRequested ||
            managed.closed ||
            managed.status !== 'checking'
        ) {
            return;
        }

        // The configured endpoint responded successfully.
        if (statusCode >= 200 && statusCode < 300) {
            this.cancelHealthCheck(managed);

            this.emitLog(
                managed,
                'system',
                `Readiness check passed: HTTP ${statusCode} from ${managed.healthCheckUrl}.`
            );

            this.emitStatus(managed, 'running');
            return;
        }

        // HTTP 404 means an HTTP server responded, but the requested
        // route was not found. Do not mistake this for a connection failure.
        if (statusCode === 404) {
            this.cancelHealthCheck(managed);

            const message =
                `The server is reachable at ${managed.healthCheckUrl}, ` +
                'but the endpoint returned HTTP 404. ' +
                'Runtime marked as running; application readiness remains unverified.';

            this.emitLog(
                managed,
                'system',
                message
            );

            // Preserve the distinction between server reachability
            // and verified application readiness.
            this.emitStatus(
                managed,
                'running',
                undefined,
                message
            );

            return;
        }

        // Redirects are not followed automatically.
        if (statusCode >= 300 && statusCode < 400) {
            this.emitLog(
                managed,
                'system',
                `Health check returned HTTP ${statusCode} from ${managed.healthCheckUrl}; redirects are not followed.`
            );
        } else if (statusCode >= 400) {
            this.emitLog(
                managed,
                'system',
                `Health check returned HTTP ${statusCode} from ${managed.healthCheckUrl}. Retrying.`
            );
        }
    } catch (error) {
        if (
            !controller.signal.aborted &&
            !managed.stopRequested &&
            !managed.closed
        ) {
            this.emitLog(
                managed,
                'system',
                `Health check request failed: ${
                    error instanceof Error
                        ? error.message
                        : String(error)
                }. Retrying.`
            );
        }
    } finally {
        if (requestTimeout) {
            clearTimeout(requestTimeout);
        }

        if (managed.healthCheckController === controller) {
            managed.healthCheckController = undefined;
        }

        managed.healthCheckInProgress = false;
    }

    if (
        managed.stopRequested ||
        managed.closed ||
        managed.status !== 'checking'
    ) {
        return;
    }

    this.scheduleHealthCheck(managed);
}

    private scheduleHealthCheck(
        managed: ManagedProcess
    ): void {
        this.clearHealthCheckTimer(managed);

        if (
            managed.stopRequested ||
            managed.closed ||
            managed.status !== 'checking'
        ) {
            return;
        }

        managed.healthCheckTimer = setTimeout(() => {
            managed.healthCheckTimer = undefined;

            void this.checkApplicationReadiness(managed);
        }, HEALTH_CHECK_INTERVAL_MS);
    }

    private cancelHealthCheck(
        managed: ManagedProcess
    ): void {
        this.clearHealthCheckTimer(managed);

        if (managed.healthCheckController) {
            managed.healthCheckController.abort();
            managed.healthCheckController = undefined;
        }
    }

    private clearHealthCheckTimer(
        managed: ManagedProcess
    ): void {
        if (managed.healthCheckTimer) {
            clearTimeout(managed.healthCheckTimer);
            managed.healthCheckTimer = undefined;
        }
    }

    // --------------------------------------------------
    // Stop process
    // --------------------------------------------------

    public async stop(
        projectId: string
    ): Promise<void> {
        const existingStop =
            this.stopOperations.get(projectId);

        if (existingStop) {
            return existingStop;
        }

        // Allow an in-progress start to finish its launcher setup first.
        const pendingStart =
            this.startOperations.get(projectId);

        if (pendingStart) {
            await pendingStart;
        }

        const managed = this.processes.get(projectId);

        if (!managed) {
            throw new Error(
                `No managed process was found for project ${projectId}.`
            );
        }

        if (managed.closed) {
            return;
        }

        // A failed readiness check does not necessarily mean the process
        // has exited. It must remain stoppable.
        if (
            managed.child.exitCode !== null &&
            managed.child.exitCode !== undefined
        ) {
            return;
        }

        const operation = this.stopInternal(managed);

        this.stopOperations.set(projectId, operation);

        try {
            await operation;
        } finally {
            if (
                this.stopOperations.get(projectId) === operation
            ) {
                this.stopOperations.delete(projectId);
            }
        }
    }

    private async stopInternal(
        managed: ManagedProcess
    ): Promise<void> {
        managed.stopRequested = true;

        this.cancelHealthCheck(managed);

        this.emitStatus(
            managed,
            'stopping'
        );

        this.emitLog(
            managed,
            'system',
            `Requesting termination for launcher PID ${managed.child.pid ?? 'unknown'}.`
        );

        try {
            const pid = managed.child.pid;

            // A process may be closing before a PID is available.
            if (!pid) {
                const closed =
                    await this.waitForCloseOrTimeout(
                        managed,
                        STOP_TIMEOUT_MS
                    );

                if (!closed) {
                    throw new Error(
                        `Could not obtain a PID or confirm launcher closure for ${managed.project.name}.`
                    );
                }

                return;
            }

            if (process.platform === 'win32') {
                await this.stopWindowsProcessTree(
                    pid,
                    managed
                );
            } else {
                const sent = managed.child.kill();

                if (!sent && !managed.closed) {
                    throw new Error(
                        `Could not send a termination signal to ${managed.project.name}.`
                    );
                }
            }

            const closed =
                await this.waitForCloseOrTimeout(
                    managed,
                    STOP_TIMEOUT_MS
                );

            if (!closed) {
                throw new Error(
                    `${managed.project.name}'s launcher did not close within ${STOP_TIMEOUT_MS} ms.`
                );
            }

            this.emitLog(
                managed,
                'system',
                'Launcher closure confirmed. Descendant shutdown has not been independently verified.'
            );

            this.emitStatus(
                managed,
                'stopped',
                managed.exitCode
            );
        } catch (error) {
            const message = error instanceof Error
                ? error.message
                : String(error);

            managed.error = message;

            this.emitLog(
                managed,
                'system',
                `Stop failed: ${message}`
            );

            this.emitStatus(
                managed,
                'failed',
                managed.exitCode,
                message
            );

            this.emit('managerError', error);

            throw error;
        }
    }

    // --------------------------------------------------
    // Stop all processes
    // --------------------------------------------------

    /**
     * Stops every managed process that may still be alive.
     *
     * Failed processes are included because a failed health check does not
     * necessarily mean the underlying launcher has exited.
     */
    public async stopAll(): Promise<RuntimeStopResult[]> {
        this.emit('managerLog', {
            message: 'Stop All requested.'
        });

        const active = this.getProcesses().filter(item => {
            const managed =
                this.processes.get(item.project.id);

            return Boolean(
                managed &&
                !managed.closed &&
                (
                    managed.status === 'starting' ||
                    managed.status === 'checking' ||
                    managed.status === 'running' ||
                    managed.status === 'stopping' ||
                    managed.status === 'failed'
                )
            );
        });

        this.emit('managerLog', {
            message:
                `Stop All found ${active.length} managed process(es) that may still be alive.`
        });

        if (active.length === 0) {
            this.emit('managerLog', {
                message: 'No active managed processes were found.'
            });

            return [];
        }

        const settled = await Promise.allSettled(
            active.map(item => this.stop(item.project.id))
        );

        const results: RuntimeStopResult[] =
            settled.map((result, index) => {
                const item = active[index];

                if (result.status === 'fulfilled') {
                    return {
                        projectId: item.project.id,
                        projectName: item.project.name,
                        success: true,
                        message:
                            'Launcher shutdown confirmed; descendant shutdown has not been independently verified.'
                    };
                }

                return {
                    projectId: item.project.id,
                    projectName: item.project.name,
                    success: false,
                    message:
                        result.reason instanceof Error
                            ? result.reason.message
                            : String(result.reason)
                };
            });

        const succeeded = results.filter(
            result => result.success
        ).length;

        const failed =
            results.length - succeeded;

        this.emit('managerLog', {
            message:
                `Stop All finished: ${succeeded} process(es) stopped, ${failed} failure(s).`
        });

        for (const result of results) {
            this.emit('managerLog', {
                message:
                    `[${result.projectName}] ` +
                    `${result.success ? 'SUCCESS' : 'FAILED'}: ${result.message}`
            });
        }

        return results;
    }

    // --------------------------------------------------
    // Windows process-tree termination
    // --------------------------------------------------

    private async stopWindowsProcessTree(
        pid: number,
        managed: ManagedProcess
    ): Promise<void> {
        try {
            const result = await execFileAsync(
                'taskkill',
                [
                    '/PID',
                    String(pid),
                    '/T',
                    '/F'
                ],
                {
                    windowsHide: true,
                    timeout: STOP_TIMEOUT_MS
                }
            );

            this.emitLog(
                managed,
                'system',
                `taskkill completed for PID ${pid}: ${
                    result.stdout ||
                    'termination command completed'
                }.`
            );
        } catch (error) {
            // The process may have exited while taskkill was running.
            if (managed.closed) {
                return;
            }

            const details = error instanceof Error
                ? error.message
                : String(error);

            throw new Error(
                `Windows could not terminate launcher PID ${pid}: ${details}`
            );
        }
    }

    // --------------------------------------------------
    // Process close handling
    // --------------------------------------------------

    private async waitForCloseOrTimeout(
        managed: ManagedProcess,
        timeoutMs: number
    ): Promise<boolean> {
        if (managed.closed) {
            return true;
        }

        let timeoutHandle:
            | ReturnType<typeof setTimeout>
            | undefined;

        const result = await Promise.race([
            managed.closePromise.then(() => true),

            new Promise<boolean>(resolve => {
                timeoutHandle = setTimeout(
                    () => resolve(false),
                    timeoutMs
                );
            })
        ]);

        if (timeoutHandle) {
            clearTimeout(timeoutHandle);
        }

        return result;
    }

    // --------------------------------------------------
    // Validation
    // --------------------------------------------------

    private validateCommand(
        project: RuntimeProject
    ): void {
        const {
            executable,
            args,
            cwd
        } = project.startCommand;

        if (
            !executable ||
            !executable.trim()
        ) {
            throw new Error(
                'The executable cannot be empty.'
            );
        }

        if (
            !cwd ||
            !cwd.trim()
        ) {
            throw new Error(
                'The working directory cannot be empty.'
            );
        }

        if (!Array.isArray(args)) {
            throw new Error(
                'The command arguments must be an array.'
            );
        }

        if (!path.isAbsolute(cwd)) {
            throw new Error(
                `The working directory must be an absolute path: ${cwd}`
            );
        }
    }

    // --------------------------------------------------
    // Runtime process conversion
    // --------------------------------------------------

    private toRuntimeProcess(
        managed: ManagedProcess
    ): RuntimeProcess {
        return {
            project: managed.project,
            status: managed.status,
            pid: managed.child.pid,
            exitCode: managed.exitCode,
            error: managed.error
        };
    }

    // --------------------------------------------------
    // Event emission
    // --------------------------------------------------

    private emitLog(
        managed: ManagedProcess,
        stream: RuntimeLogEvent['stream'],
        message: string
    ): void {
        const event: RuntimeLogEvent = {
            projectId: managed.project.id,
            projectName: managed.project.name,
            stream,
            message,
            timestamp: new Date()
        };

        this.emit('log', event);
    }

    private emitStatus(
        managed: ManagedProcess,
        status: RuntimeStatus,
        exitCode?: number | null,
        error?: string
    ): void {
        const previousStatus = managed.status;

        managed.status = status;

        if (exitCode !== undefined) {
            managed.exitCode = exitCode;
        }

        if (error !== undefined) {
            managed.error = error;
        } else if (
            status === 'starting' ||
            status === 'checking' ||
            status === 'running' ||
            status === 'stopped'
        ) {
            managed.error = undefined;
        }

        const event: RuntimeStatusEvent = {
            projectId: managed.project.id,
            projectName: managed.project.name,
            previousStatus,
            status,
            pid: managed.child.pid,
            exitCode: managed.exitCode,
            error: managed.error
        };

        this.emit('status', event);
    }

    // --------------------------------------------------
    // Cleanup
    // --------------------------------------------------

    public dispose(): void {
        if (this.disposed) {
            return;
        }

        this.disposed = true;

        // Dispose is synchronous, so shutdown continues asynchronously.
        // Errors are reported without creating an unhandled rejection.
        void this.stopAll().catch(error => {
            this.emit('managerError', error);
        });
    }
}