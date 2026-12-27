import * as vscode from 'vscode';

import { ProcessManager } from './processManager';
import { formatCommandLine } from './commandLine';
import {
    createConfiguredRuntimes,
    detectRuntimeProjects
} from './runtimeDetector';
import { createNonce, renderWebviewHtml } from '../ui/webviewHtml';
import { getDashboardBody } from './dashboardHtml';

import type {
    RuntimeProject,
    RuntimeStatus
} from './runtimeTypes';

import type {
    RuntimeLogEvent,
    RuntimeStatusEvent
} from './processManager';

interface DashboardLog {
    projectId: string;
    projectName: string;
    stream: 'stdout' | 'stderr' | 'system';
    message: string;
    timestamp: string;
}

interface ProcessSnapshot {
    project: RuntimeProject;
    status: RuntimeStatus;
    pid?: number;
    exitCode?: number | null;
    error?: string;
    url?: string;
    port?: number;
    commandLine: string;
    /** ISO time the current run began; cleared when it ends. */
    startedAt?: string;
    restarts: number;
}

interface DashboardMessage {
    type?: string;
    projectId?: string;
    text?: string;
    suggestedName?: string;
}

/** Start order for "Start All": servers before the clients that call them. */
const START_ORDER: Record<string, number> = {
    infrastructure: 0,
    backend: 1,
    unknown: 2,
    frontend: 3
};

/** Files whose changes can alter what the detector finds. */
const MANIFEST_GLOB =
    '**/{package.json,pom.xml,build.gradle,build.gradle.kts,go.mod,Cargo.toml,' +
    'pyproject.toml,requirements.txt,Pipfile,manage.py,compose.y*ml,' +
    'docker-compose.y*ml,*.csproj,Gemfile,artisan,composer.json,deno.json,deno.jsonc}';

interface PackageJson {
    scripts?: Record<string, string>;
    devDependencies?: Record<string, string>;
    dependencies?: Record<string, string>;
}

export class RuntimeDashboardProvider {
    private panel: vscode.WebviewPanel | undefined;

    private projects: RuntimeProject[] = [];

    private readonly logs: DashboardLog[] = [];
    private readonly disposables: vscode.Disposable[] = [];

    // Browser URLs and health-check URLs must remain independent.
    private readonly discoveredUrls = new Map<string, string>();
    private readonly healthCheckUrls = new Map<string, string>();

    private readonly pendingStarts = new Set<string>();
    private readonly pendingStops = new Set<string>();
    private readonly logBuffers = new Map<string, string>();

    private readonly maxLogs = 3000;

    private readonly startedAt = new Map<string, string>();
    private readonly restartCounts = new Map<string, number>();

    private pendingLogs: DashboardLog[] = [];
    private logFlushTimer: ReturnType<typeof setTimeout> | undefined;
    private refreshTimer: ReturnType<typeof setTimeout> | undefined;
    private warnedUntrusted = false;

    private refreshOperation: Promise<void> | undefined;
    private stopAllOperation: Promise<void> | undefined;

    constructor(
        private readonly context: vscode.ExtensionContext,
        private readonly processManager: ProcessManager
    ) {
        this.processManager.on('status', this.handleStatus);
        this.processManager.on('log', this.handleLog);
        this.processManager.on('managerError', this.handleManagerError);
        this.processManager.on('managerLog', this.handleManagerLog);

        const refresh = (): void => {
            void this.refreshProjects().catch(error => {
                this.reportError(error);
            });
        };

        this.disposables.push(
            vscode.workspace.onDidChangeWorkspaceFolders(refresh),
            vscode.workspace.onDidGrantWorkspaceTrust(refresh),
            vscode.workspace.onDidChangeConfiguration(event => {
                if (event.affectsConfiguration('codebase-atlas.runtime')) {
                    refresh();
                }
            })
        );

        // Keep the detected list in step with manifest changes while the
        // dashboard is open.
        const watcher = vscode.workspace.createFileSystemWatcher(MANIFEST_GLOB);
        const scheduleRefresh = (): void => {
            if (!this.panel) {
                return;
            }

            clearTimeout(this.refreshTimer);
            this.refreshTimer = setTimeout(refresh, 1000);
        };

        this.disposables.push(
            watcher,
            watcher.onDidCreate(scheduleRefresh),
            watcher.onDidChange(scheduleRefresh),
            watcher.onDidDelete(scheduleRefresh)
        );
    }

    public async show(): Promise<void> {
        if (this.panel) {
            this.panel.reveal(vscode.ViewColumn.One);
            await this.refreshProjects();
            return;
        }

        this.panel = vscode.window.createWebviewPanel(
            'codebaseAtlasRuntimeDashboard',
            'Codebase Atlas: Runtime Dashboard',
            vscode.ViewColumn.One,
            {
                enableScripts: true,
                retainContextWhenHidden: true,
                localResourceRoots: [
                    vscode.Uri.joinPath(
                        this.context.extensionUri,
                        'media',
                        'dashboard'
                    )
                ]
            }
        );

        this.panel.iconPath = new vscode.ThemeIcon('dashboard');
        this.panel.webview.html = this.getHtml(this.panel.webview);

        this.disposables.push(
            this.panel.webview.onDidReceiveMessage(
                (message: DashboardMessage) => {
                    void this.handleMessage(message);
                }
            )
        );

        this.disposables.push(
            this.panel.onDidDispose(() => {
                this.panel = undefined;
            })
        );

        await this.refreshProjects();
    }

    public dispose(): void {
        this.processManager.off('status', this.handleStatus);
        this.processManager.off('log', this.handleLog);
        this.processManager.off('managerError', this.handleManagerError);
        this.processManager.off('managerLog', this.handleManagerLog);

        for (const disposable of this.disposables.splice(0)) {
            disposable.dispose();
        }

        clearTimeout(this.logFlushTimer);
        clearTimeout(this.refreshTimer);

        this.panel?.dispose();
        this.panel = undefined;
    }

    private readonly handleStatus = (
        event: RuntimeStatusEvent
    ): void => {
        if (event.status === 'starting') {
            this.startedAt.set(event.projectId, new Date().toISOString());
        } else if (
            event.status === 'stopped' ||
            event.status === 'failed' ||
            event.status === 'detected'
        ) {
            this.startedAt.delete(event.projectId);
        }

        this.postMessage({
            type: 'status',
            event: {
                ...event,
                timestamp: new Date().toISOString()
            }
        });

        this.postMessage({
            type: 'processes',
            processes: this.getProcessSnapshots()
        });
    };

    private readonly handleLog = (
        event: RuntimeLogEvent
    ): void => {
        this.rememberLog(event);
        this.queueLog(this.toDashboardLog(event));
        this.inspectLogForUrl(event);
    };

    private readonly handleManagerError = (
        error: unknown
    ): void => {
        this.reportError(error);
    };

    private readonly handleManagerLog = (
        event: { message?: string }
    ): void => {
        if (event?.message) {
            this.appendSystemLog('Codebase Atlas', event.message);
        }
    };

    private async handleMessage(
        message: DashboardMessage
    ): Promise<void> {
        try {
            switch (message.type) {
                case 'refresh':
                    await this.refreshProjects();
                    break;

                case 'start':
                    await this.startRuntime(message.projectId);
                    break;

                case 'stop':
                    await this.stopRuntime(message.projectId);
                    break;

                case 'startAll':
                    await this.startAll();
                    break;

                case 'restart':
                    await this.restartRuntime(message.projectId);
                    break;

                case 'revealFolder':
                    await this.revealFolder(message.projectId);
                    break;

                case 'copyCommand':
                    await this.copyCommand(message.projectId);
                    break;

                case 'saveLogs':
                    await this.saveLogs(message.text, message.suggestedName);
                    break;

                case 'stopAll': {
                    const confirmation =
                        await vscode.window.showWarningMessage(
                            'Stop all runtimes managed by Codebase Atlas?',
                            { modal: true },
                            'Stop All'
                        );

                    if (confirmation === 'Stop All') {
                        await this.stopAll();
                    } else {
                        this.postMessage({
                            type: 'operationFinished',
                            operation: 'stopAll'
                        });
                    }

                    break;
                }

                case 'openUrl':
                    await this.openUrl(message.projectId);
                    break;

                case 'showLogs':
                    await vscode.commands.executeCommand(
                        'codebase-atlas.showRuntimeLogs'
                    );
                    break;

                case 'clearLogs':
                    this.logs.length = 0;
                    this.postMessage({ type: 'clearLogs' });
                    break;

                default:
                    console.warn(
                        `[Codebase Atlas] Unknown message: ${message.type}`
                    );
            }
        } catch (error) {
            this.reportError(error);
        }
    }

    private async refreshProjects(): Promise<void> {
        if (this.refreshOperation) {
            return this.refreshOperation;
        }

        const operation = this.refreshProjectsInternal();
        this.refreshOperation = operation;

        try {
            await operation;
        } finally {
            if (this.refreshOperation === operation) {
                this.refreshOperation = undefined;
            }
        }
    }

    private async refreshProjectsInternal(): Promise<void> {
        const workspace = vscode.workspace.workspaceFolders?.[0];

        if (!workspace) {
            this.projects = [];

            this.postMessage({
                type: 'initialData',
                projects: [],
                processes: [],
                logs: this.logs,
                workspaceName: 'No workspace open'
            });

            return;
        }

        const detected = await detectRuntimeProjects(
            workspace.uri.fsPath
        );

        const configured = this.readConfiguredRuntimes(
            workspace.uri.fsPath
        );

        const merged = new Map<string, RuntimeProject>();

        for (const project of [...detected, ...configured]) {
            if (!merged.has(project.id)) {
                merged.set(project.id, project);
            }
        }

        this.projects = [...merged.values()];

        await this.discoverConfiguredUrls();

        this.postMessage({
            type: 'initialData',
            projects: this.projects,
            processes: this.getProcessSnapshots(),
            logs: this.logs,
            workspaceName: workspace.name
        });
    }

    private async startRuntime(
        projectId?: string
    ): Promise<void> {
        if (!projectId) {
            throw new Error('No project was selected.');
        }

        if (this.pendingStarts.has(projectId)) {
            return;
        }

        if (this.pendingStops.has(projectId)) {
            throw new Error(
                'This runtime is stopping. Wait for it to finish before starting it again.'
            );
        }

        const project = this.projects.find(
            item => item.id === projectId
        );

        if (!project) {
            throw new Error(
                'Project not found. Refresh the dashboard and try again.'
            );
        }

        const current = this.processManager.getProcess(projectId);

        if (
            current?.status === 'starting' ||
            current?.status === 'checking' ||
            current?.status === 'running' ||
            current?.status === 'stopping'
        ) {
            return;
        }

        // ProcessManager rejects a failed process that is still alive.
        // Ask the user to stop it rather than attempting a duplicate start.
        if (current?.status === 'failed') {
            throw new Error(
                `${project.name} is marked as failed. Stop it first, then retry.`
            );
        }

        this.pendingStarts.add(projectId);

        try {
            this.discoveredUrls.delete(projectId);
            this.healthCheckUrls.delete(projectId);
            this.logBuffers.delete(projectId);

            const healthCheckUrl =
                await this.getHealthCheckUrl(project);

            if (healthCheckUrl) {
                this.healthCheckUrls.set(
                    projectId,
                    healthCheckUrl
                );
            }

            this.postMessage({
                type: 'processes',
                processes: this.getProcessSnapshots()
            });

            this.appendSystemLog(
                project.name,
                healthCheckUrl
                    ? `Starting runtime. Readiness check: ${healthCheckUrl}`
                    : 'Starting runtime without an HTTP readiness check.'
            );

            await this.processManager.start(
                project,
                healthCheckUrl
            );

            this.postMessage({
                type: 'processes',
                processes: this.getProcessSnapshots()
            });
        } finally {
            this.pendingStarts.delete(projectId);
        }
    }

    private async stopRuntime(
        projectId?: string
    ): Promise<void> {
        if (!projectId) {
            throw new Error('No project was selected.');
        }

        if (this.pendingStops.has(projectId)) {
            return;
        }

        if (this.pendingStarts.has(projectId)) {
            // Allow the start request to settle before asking the manager
            // to stop the resulting process.
            const deadline = Date.now() + 10_000;

            while (
                this.pendingStarts.has(projectId) &&
                Date.now() < deadline
            ) {
                await new Promise(resolve => setTimeout(resolve, 50));
            }
        }

        this.pendingStops.add(projectId);

        try {
            await this.processManager.stop(projectId);

            this.appendSystemLog(
                this.projects.find(p => p.id === projectId)?.name
                    ?? projectId,
                'Stop request completed.'
            );

            this.postMessage({
                type: 'processes',
                processes: this.getProcessSnapshots()
            });
        } finally {
            this.pendingStops.delete(projectId);
        }
    }

    private async startAll(): Promise<void> {
        if (this.projects.length === 0) {
            await this.refreshProjects();
        }

        if (this.projects.length === 0) {
            throw new Error('No runnable projects were detected.');
        }

        const ordered = [...this.projects].sort(
            (a, b) =>
                (START_ORDER[a.type] ?? 2) - (START_ORDER[b.type] ?? 2)
        );

        const results = await Promise.allSettled(
            ordered.map(project => this.startRuntime(project.id))
        );

        const failures = results.filter(
            result => result.status === 'rejected'
        );

        this.postMessage({
            type: 'processes',
            processes: this.getProcessSnapshots()
        });

        if (failures.length > 0) {
            throw new Error(
                `${failures.length} runtime(s) could not be started. ` +
                'Check the runtime logs for details.'
            );
        }

        this.appendSystemLog(
            'Codebase Atlas',
            `Start All requested for ${this.projects.length} runtime(s).`
        );
    }

    private async stopAll(): Promise<void> {
        if (this.stopAllOperation) {
            return this.stopAllOperation;
        }

        const operation = this.stopAllInternal();
        this.stopAllOperation = operation;

        try {
            await operation;
        } finally {
            if (this.stopAllOperation === operation) {
                this.stopAllOperation = undefined;
            }
        }
    }

    private async stopAllInternal(): Promise<void> {
        this.postMessage({
            type: 'operationStarted',
            operation: 'stopAll'
        });

        // Include failed runtimes: their launcher may still be alive after
        // a readiness timeout.
        const active = this.processManager.getProcesses().filter(
            item =>
                item.status === 'starting' ||
                item.status === 'checking' ||
                item.status === 'running' ||
                item.status === 'stopping' ||
                item.status === 'failed'
        );

        for (const item of active) {
            this.pendingStops.add(item.project.id);
        }

        try {
            const results = await this.processManager.stopAll();

            const succeeded = results.filter(result => result.success);
            const failed = results.filter(result => !result.success);

            for (const result of results) {
                this.appendSystemLog(
                    result.projectName,
                    `${result.success ? 'SUCCESS' : 'FAILED'}: ${result.message}`
                );
            }

            this.postMessage({
                type: 'stopAllResult',
                results,
                succeeded: succeeded.length,
                failed: failed.length
            });

            this.postMessage({
                type: 'processes',
                processes: this.getProcessSnapshots()
            });

            if (failed.length > 0) {
                const message =
                    `Stop All finished with ${failed.length} failure(s). ` +
                    `${succeeded.length} process(es) stopped successfully.`;

                this.postMessage({
                    type: 'operationError',
                    message
                });

                void vscode.window.showWarningMessage(message);
            } else {
                const message =
                    `Stop All completed: ${succeeded.length} process(es) stopped.`;

                this.appendSystemLog('Codebase Atlas', message);
                void vscode.window.showInformationMessage(message);
            }
        } finally {
            for (const item of active) {
                this.pendingStops.delete(item.project.id);
            }

            this.postMessage({
                type: 'operationFinished',
                operation: 'stopAll'
            });
        }
    }

    private async openUrl(projectId?: string): Promise<void> {
        if (!projectId) {
            throw new Error('No project was selected.');
        }

        const url = this.discoveredUrls.get(projectId);

        if (!url) {
            throw new Error(
                'No application URL is available yet. Check the runtime logs or project configuration.'
            );
        }

        await vscode.env.openExternal(vscode.Uri.parse(url));
    }

    private getProcessSnapshots(): ProcessSnapshot[] {
        const processes = this.processManager.getProcesses();

        return this.projects.map(project => {
            const process = processes.find(
                item => item.project.id === project.id
            );

            const url = this.discoveredUrls.get(project.id);

            return {
                project,
                status: process?.status ?? 'detected',
                pid: process?.pid,
                exitCode: process?.exitCode,
                error: process?.error,
                url,
                port: url ? this.portOf(url) : undefined,
                commandLine: formatCommandLine(project.startCommand),
                startedAt: this.startedAt.get(project.id),
                restarts: this.restartCounts.get(project.id) ?? 0
            };
        });
    }

    private rememberLog(event: RuntimeLogEvent): void {
        this.logs.push(this.toDashboardLog(event));

        if (this.logs.length > this.maxLogs) {
            this.logs.splice(
                0,
                this.logs.length - this.maxLogs
            );
        }
    }

    private appendSystemLog(
        projectName: string,
        message: string
    ): void {
        const event: DashboardLog = {
            projectId: 'codebase-atlas',
            projectName,
            stream: 'system',
            message,
            timestamp: new Date().toISOString()
        };

        this.logs.push(event);

        if (this.logs.length > this.maxLogs) {
            this.logs.splice(
                0,
                this.logs.length - this.maxLogs
            );
        }

        this.queueLog(event);
    }

    private toDashboardLog(
        event: RuntimeLogEvent
    ): DashboardLog {
        return {
            projectId: event.projectId,
            projectName: event.projectName,
            stream: event.stream,
            message: event.message,
            timestamp: event.timestamp.toISOString()
        };
    }

    /**
     * Buffer startup output because URLs may be split across log chunks.
     */
    private inspectLogForUrl(event: RuntimeLogEvent): void {
        const previous =
            this.logBuffers.get(event.projectId) ?? '';

        const combined = `${previous}${event.message}`;

        this.logBuffers.set(
            event.projectId,
            combined.slice(-8192)
        );

        const url = this.extractLocalUrl(combined);

        if (!url) {
            return;
        }

        const existing = this.discoveredUrls.get(event.projectId);

        if (existing === url) {
            return;
        }

        this.discoveredUrls.set(event.projectId, url);

        this.appendSystemLog(
            event.projectName,
            `Detected application URL: ${url}`
        );

        this.postMessage({
            type: 'processes',
            processes: this.getProcessSnapshots()
        });
    }

    private extractLocalUrl(
        message: string
    ): string | undefined {
        const cleanMessage = message
            .replace(/\x1B\[[0-?]*[ -/]*[@-~]/g, '')
            .replace(/\x1B\][^\x07]*(?:\x07|\x1B\\)/g, '');

        const urlPattern =
            /https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?(?:\/[^\s"'<>]*)?/i;

        const urlMatch = cleanMessage.match(urlPattern);

        if (urlMatch?.[0]) {
            const candidate = urlMatch[0].replace(/[),.;]+$/, '');

            try {
                const parsed = new URL(candidate);
                const port = Number(parsed.port);

                if (
                    ['localhost', '127.0.0.1', '[::1]'].includes(
                        parsed.hostname
                    ) &&
                    parsed.port &&
                    Number.isInteger(port) &&
                    port >= 1 &&
                    port <= 65535
                ) {
                    return parsed.toString().replace(/\/$/, '');
                }
            } catch {
                // Continue with framework-specific detection.
            }
        }

        const tomcatMatch = cleanMessage.match(
            /Tomcat started on port\s+(\d+)\s+\((https?)\)/i
        );

        if (tomcatMatch) {
            const port = Number(tomcatMatch[1]);
            const protocol = tomcatMatch[2].toLowerCase();

            if (
                Number.isInteger(port) &&
                port >= 1 &&
                port <= 65535
            ) {
                return `${protocol}://localhost:${port}`;
            }
        }

        // Handle Vite output such as:
        // Local: http://localhost:5173/
        // Network URLs are deliberately excluded.
        const viteMatch = cleanMessage.match(
            /Local:\s*(https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\]:?)(?::\d{1,5})?\/?)/i
        );

        if (viteMatch?.[1]) {
            try {
                const parsed = new URL(viteMatch[1]);

                if (
                    ['localhost', '127.0.0.1', '[::1]'].includes(
                        parsed.hostname
                    ) &&
                    parsed.port
                ) {
                    return parsed.toString().replace(/\/$/, '');
                }
            } catch {
                // Ignore malformed URLs.
            }
        }

        return undefined;
    }

    /**
     * Resolve an HTTP readiness URL without confusing it with the URL
     * displayed to the user.
     *
     * A base URL is only a probe candidate, not proof that the application
     * will return a successful HTTP response there.
     */
    private async getHealthCheckUrl(
        project: RuntimeProject
    ): Promise<string | undefined> {
        // A URL the user declared is trusted as the readiness probe.
        if (project.url) {
            return project.url;
        }

        // Only Node.js projects and Spring Boot have a dependable probe.
        // Other ecosystems report their URL in the process output instead,
        // and probing a guessed path could mark a healthy server as failed.
        const nodeLike = ['npm', 'yarn', 'pnpm', 'bun'].includes(
            project.manager
        );

        if (!nodeLike && project.framework !== 'Spring Boot') {
            return undefined;
        }

        if (project.type === 'frontend') {
            const packageJson = await this.readPackageJson(project);

            if (!packageJson) {
                return undefined;
            }

            const scripts = packageJson.scripts ?? {};
            const devScript = scripts.dev ?? '';
            const startScript = scripts.start ?? '';

            const isVite =
                /\bvite\b/i.test(devScript) ||
                /\bvite\b/i.test(startScript) ||
                Boolean(
                    packageJson.dependencies?.vite ||
                    packageJson.devDependencies?.vite
                );

            if (isVite) {
                // Vite's default port is a candidate only. If Vite selects
                // another port, inspectLogForUrl updates the browser URL.
                return 'http://localhost:5173/';
            }

            return undefined;
        }

        if (project.type !== 'backend') {
            return undefined;
        }

        const configuration = await this.readSpringConfiguration(project);

        if (configuration.managementPort) {
            return `http://localhost:${configuration.managementPort}/actuator/health`;
        }

        if (configuration.serverPort) {
            // Spring Boot commonly has no handler at "/". Prefer the
            // conventional Actuator endpoint when Actuator is configured.
            if (configuration.hasActuator) {
                return `http://localhost:${configuration.serverPort}/actuator/health`;
            }

            // A root URL can still be useful as a reachability probe, but
            // a 404 will not be considered ready by ProcessManager.
            return `http://localhost:${configuration.serverPort}/`;
        }

        if (
            project.manager === 'maven' ||
            project.manager === 'gradle'
        ) {
            return 'http://localhost:8080/';
        }

        return undefined;
    }

    private async readPackageJson(
        project: RuntimeProject
    ): Promise<PackageJson | undefined> {
        const packageJsonUri = vscode.Uri.joinPath(
            vscode.Uri.file(project.directory),
            'package.json'
        );

        try {
            const bytes = await vscode.workspace.fs.readFile(
                packageJsonUri
            );

            return JSON.parse(
                Buffer.from(bytes).toString('utf8')
            ) as PackageJson;
        } catch {
            return undefined;
        }
    }

    private async readSpringConfiguration(
        project: RuntimeProject
    ): Promise<{
        serverPort?: number;
        managementPort?: number;
        hasActuator: boolean;
    }> {
        const directory = vscode.Uri.file(project.directory);

        const configFiles = [
            vscode.Uri.joinPath(
                directory,
                'src',
                'main',
                'resources',
                'application.properties'
            ),
            vscode.Uri.joinPath(
                directory,
                'src',
                'main',
                'resources',
                'application.yml'
            ),
            vscode.Uri.joinPath(
                directory,
                'src',
                'main',
                'resources',
                'application.yaml'
            )
        ];

        let serverPort: number | undefined;
        let managementPort: number | undefined;
        let hasActuator = false;

        for (const uri of configFiles) {
            try {
                const bytes = await vscode.workspace.fs.readFile(uri);
                const content = Buffer.from(bytes).toString('utf8');

                const propertiesPort = content.match(
                    /^\s*server\.port\s*=\s*(\d+)\s*$/m
                );

                const yamlPort = content.match(
                    /^\s*server:\s*(?:#.*)?\r?\n(?:[ \t]+.*\r?\n)*?[ \t]+port:\s*(\d+)\s*$/m
                );

                const managementPropertiesPort = content.match(
                    /^\s*management\.server\.port\s*=\s*(\d+)\s*$/m
                );

                const managementYamlPort = content.match(
                    /^\s*management:\s*(?:#.*)?\r?\n(?:[ \t]+.*\r?\n)*?[ \t]+server:\s*(?:#.*)?\r?\n(?:[ \t]+.*\r?\n)*?[ \t]+port:\s*(\d+)\s*$/m
                );

                const actuatorProperties = content.match(
                    /^\s*management\.endpoints\.web\.exposure\.include\s*=.*\bhealth\b/im
                );

                const actuatorYaml = content.match(
                    /^\s*management:\s*[\s\S]*?\bendpoints:\s*[\s\S]*?\bweb:\s*[\s\S]*?\bexposure:\s*[\s\S]*?\binclude:\s*.*\bhealth\b/im
                );

                const detectedServerPort =
                    propertiesPort?.[1] ?? yamlPort?.[1];

                const detectedManagementPort =
                    managementPropertiesPort?.[1] ??
                    managementYamlPort?.[1];

                if (detectedServerPort && !serverPort) {
                    serverPort = this.validatePort(detectedServerPort);
                }

                if (detectedManagementPort && !managementPort) {
                    managementPort = this.validatePort(
                        detectedManagementPort
                    );
                }

                if (actuatorProperties || actuatorYaml) {
                    hasActuator = true;
                }
            } catch {
                // Configuration files are optional.
            }
        }

        // Also inspect dependencies for Spring Boot Actuator.
        try {
            const pomUri = vscode.Uri.joinPath(
                directory,
                'pom.xml'
            );

            const pomBytes = await vscode.workspace.fs.readFile(pomUri);
            const pom = Buffer.from(pomBytes).toString('utf8');

            if (/spring-boot-starter-actuator/i.test(pom)) {
                hasActuator = true;
            }
        } catch {
            // Maven pom.xml may not exist.
        }

        return {
            serverPort,
            managementPort,
            hasActuator
        };
    }

    private validatePort(value: string): number | undefined {
        const port = Number(value);

        return Number.isInteger(port) && port >= 1 && port <= 65535
            ? port
            : undefined;
    }

    private async discoverConfiguredUrls(): Promise<void> {
        for (const project of this.projects) {
            // Do not overwrite a URL already discovered from runtime output.
            if (this.discoveredUrls.has(project.id)) {
                continue;
            }

            if (project.url) {
                this.discoveredUrls.set(project.id, project.url);
                continue;
            }

            const isJavaOrNode =
                ['npm', 'yarn', 'pnpm', 'bun', 'maven', 'gradle']
                    .includes(project.manager);

            if (!isJavaOrNode) {
                continue;
            }

            if (project.type === 'backend') {
                const config = await this.readSpringConfiguration(project);

                if (config.serverPort) {
                    this.discoveredUrls.set(
                        project.id,
                        `http://localhost:${config.serverPort}`
                    );
                }
            }

            if (project.type === 'frontend') {
                const packageJson = await this.readPackageJson(project);

                const scripts = packageJson?.scripts ?? {};
                const isVite =
                    /\bvite\b/i.test(scripts.dev ?? '') ||
                    /\bvite\b/i.test(scripts.start ?? '') ||
                    Boolean(
                        packageJson?.dependencies?.vite ||
                        packageJson?.devDependencies?.vite
                    );

                if (isVite) {
                    this.discoveredUrls.set(
                        project.id,
                        'http://localhost:5173'
                    );
                }
            }
        }
    }

    private reportError(error: unknown): void {
        const message = this.getErrorMessage(error);

        this.appendSystemLog(
            'Codebase Atlas',
            `ERROR: ${message}`
        );

        this.postMessage({
            type: 'operationError',
            message
        });

        void vscode.window.showErrorMessage(
            `Codebase Atlas Runtime: ${message}`
        );
    }

    private postMessage(message: unknown): void {
        if (!this.panel) {
            return;
        }

        void this.panel.webview.postMessage(message);
    }

    private getErrorMessage(error: unknown): string {
        return error instanceof Error
            ? error.message
            : String(error);
    }

    private getHtml(webview: vscode.Webview): string {
        const mediaRoot = vscode.Uri.joinPath(
            this.context.extensionUri,
            'media',
            'dashboard'
        );

        const asset = (name: string): string =>
            webview
                .asWebviewUri(vscode.Uri.joinPath(mediaRoot, name))
                .toString();

        return renderWebviewHtml({
            title: 'Codebase Atlas Runtime Dashboard',
            cspSource: webview.cspSource,
            nonce: createNonce(),
            styleUri: asset('dashboard.css'),
            scriptUri: asset('dashboard.js'),
            body: getDashboardBody()
        });
    }

    // --------------------------------------------------
    // Dashboard actions added in 0.0.8
    // --------------------------------------------------

    private async restartRuntime(projectId?: string): Promise<void> {
        if (!projectId) {
            throw new Error('No project was selected.');
        }

        const current = this.processManager.getProcess(projectId);
        const name =
            this.projects.find(item => item.id === projectId)?.name ??
            projectId;

        if (
            current &&
            current.status !== 'stopped' &&
            current.status !== 'detected'
        ) {
            this.appendSystemLog(name, 'Restarting runtime.');
            await this.stopRuntime(projectId);
        }

        this.restartCounts.set(
            projectId,
            (this.restartCounts.get(projectId) ?? 0) + 1
        );

        await this.startRuntime(projectId);
    }

    private async revealFolder(projectId?: string): Promise<void> {
        const project = this.projects.find(item => item.id === projectId);

        if (!project) {
            throw new Error('Project not found. Refresh and try again.');
        }

        await vscode.commands.executeCommand(
            'revealFileInOS',
            vscode.Uri.file(project.directory)
        );
    }

    private async copyCommand(projectId?: string): Promise<void> {
        const project = this.projects.find(item => item.id === projectId);

        if (!project) {
            throw new Error('Project not found. Refresh and try again.');
        }

        await vscode.env.clipboard.writeText(
            `cd "${project.startCommand.cwd}" && ${formatCommandLine(project.startCommand)}`
        );

        this.postMessage({
            type: 'toast',
            text: 'Command copied to the clipboard.'
        });
    }

    private async saveLogs(
        text?: string,
        suggestedName?: string
    ): Promise<void> {
        if (!text || text.length > 32 * 1024 * 1024) {
            return;
        }

        const folder = vscode.workspace.workspaceFolders?.[0]?.uri;
        const safeName = (suggestedName ?? 'runtime-logs')
            .replace(/[^\w.-]+/g, '-')
            .slice(0, 60);

        const target = await vscode.window.showSaveDialog({
            defaultUri: folder
                ? vscode.Uri.joinPath(folder, `${safeName}.log`)
                : undefined,
            filters: { 'Log files': ['log', 'txt'] },
            saveLabel: 'Save logs'
        });

        if (!target) {
            return;
        }

        await vscode.workspace.fs.writeFile(
            target,
            Buffer.from(text, 'utf8')
        );

        this.postMessage({ type: 'toast', text: 'Logs saved.' });
    }

    private readConfiguredRuntimes(workspaceRoot: string): RuntimeProject[] {
        const raw = vscode.workspace
            .getConfiguration('codebase-atlas')
            .get<unknown>('runtime.customRuntimes');

        if (!Array.isArray(raw) || raw.length === 0) {
            return [];
        }

        // Starting a configured command runs code from the workspace, so it
        // is only honoured in a trusted workspace.
        if (!vscode.workspace.isTrusted) {
            if (!this.warnedUntrusted) {
                this.warnedUntrusted = true;
                this.appendSystemLog(
                    'Codebase Atlas',
                    'Custom runtimes are ignored until you trust this workspace.'
                );
            }

            return [];
        }

        const { projects, problems } = createConfiguredRuntimes(
            workspaceRoot,
            raw
        );

        for (const problem of problems) {
            this.appendSystemLog(
                'Codebase Atlas',
                `Custom runtime ignored: ${problem}`
            );
        }

        return projects;
    }

    private portOf(url: string): number | undefined {
        try {
            const port = Number(new URL(url).port);

            return Number.isInteger(port) && port > 0 ? port : undefined;
        } catch {
            return undefined;
        }
    }

    /** Coalesce bursts of output into one message every few milliseconds. */
    private queueLog(log: DashboardLog): void {
        if (!this.panel) {
            return;
        }

        this.pendingLogs.push(log);

        if (this.logFlushTimer) {
            return;
        }

        this.logFlushTimer = setTimeout(() => {
            this.logFlushTimer = undefined;

            const logs = this.pendingLogs;
            this.pendingLogs = [];

            if (logs.length > 0) {
                this.postMessage({ type: 'logs', logs });
            }
        }, 60);
    }
}
