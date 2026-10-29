import * as vscode from 'vscode';

import { ProcessManager } from './processManager';
import { detectRuntimeProjects } from './runtimeDetector';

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
}

interface DashboardMessage {
    type?: string;
    projectId?: string;
}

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

    private readonly maxLogs = 1000;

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

        this.disposables.push(
            vscode.workspace.onDidChangeWorkspaceFolders(() => {
                void this.refreshProjects().catch(error => {
                    this.reportError(error);
                });
            })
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
                localResourceRoots: []
            }
        );

        this.panel.iconPath = new vscode.ThemeIcon('dashboard');
        this.panel.webview.html = this.getHtml();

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

        this.panel?.dispose();
        this.panel = undefined;
    }

    private readonly handleStatus = (
        event: RuntimeStatusEvent
    ): void => {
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

        this.postMessage({
            type: 'log',
            log: this.toDashboardLog(event)
        });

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

        this.projects = await detectRuntimeProjects(
            workspace.uri.fsPath
        );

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

        const results = await Promise.allSettled(
            this.projects.map(project => this.startRuntime(project.id))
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

            return {
                project,
                status: process?.status ?? 'detected',
                pid: process?.pid,
                exitCode: process?.exitCode,
                error: process?.error,
                url: this.discoveredUrls.get(project.id)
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

        this.postMessage({
            type: 'log',
            log: event
        });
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

    private getHtml(): string {
        const nonce = getNonce();

        return /* html */ `
<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta
        http-equiv="Content-Security-Policy"
        content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';"
    >
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Codebase Atlas Runtime Dashboard</title>

    <style>
        :root {
            color-scheme: light dark;
            --border: var(--vscode-panel-border);
            --muted: var(--vscode-descriptionForeground);
            --surface: var(--vscode-editorWidget-background);
            --success: var(--vscode-testing-iconPassed, #3fb950);
            --warning: var(--vscode-editorWarning-foreground, #d29922);
            --danger: var(--vscode-errorForeground, #f85149);
        }

        * { box-sizing: border-box; }

        body {
            margin: 0;
            padding: 24px;
            color: var(--vscode-foreground);
            background: var(--vscode-editor-background);
            font-family: var(--vscode-font-family);
            font-size: var(--vscode-font-size);
        }

        header, .section-heading, .logs-toolbar {
            display: flex;
            justify-content: space-between;
            align-items: center;
            flex-wrap: wrap;
            gap: 12px;
        }

        header { margin-bottom: 24px; }
        h1 { margin: 0 0 8px; font-size: 25px; }
        h2 { font-size: 16px; }
        .muted, .subtitle { color: var(--muted); }

        .toolbar, .actions, .card-actions {
            display: flex;
            flex-wrap: wrap;
            gap: 8px;
        }

        button {
            padding: 7px 12px;
            border: 1px solid var(--vscode-button-border, transparent);
            border-radius: 4px;
            color: var(--vscode-button-foreground);
            background: var(--vscode-button-background);
            cursor: pointer;
            font: inherit;
        }

        button:hover {
            background: var(--vscode-button-hoverBackground);
        }

        button:disabled {
            opacity: .45;
            cursor: not-allowed;
        }

        button.secondary {
            color: var(--vscode-button-secondaryForeground);
            background: var(--vscode-button-secondaryBackground);
        }

        button.danger { color: white; background: #a1260d; }

        .summary {
            display: grid;
            grid-template-columns: repeat(auto-fit, minmax(125px, 1fr));
            gap: 12px;
            margin-bottom: 28px;
        }

        .metric, .runtime-card, .logs-panel {
            border: 1px solid var(--border);
            border-radius: 8px;
            background: var(--surface);
        }

        .metric { padding: 16px; }

        .metric-value {
            display: block;
            font-size: 27px;
            font-weight: 600;
            margin-bottom: 5px;
        }

        .metric-label { color: var(--muted); font-size: 12px; }

        .runtime-grid {
            display: grid;
            grid-template-columns: repeat(auto-fit, minmax(270px, 1fr));
            gap: 14px;
            margin-bottom: 28px;
        }

        .runtime-card { padding: 18px; min-width: 0; }

        .card-top {
            display: flex;
            justify-content: space-between;
            gap: 10px;
            align-items: flex-start;
        }

        .card-title {
            font-size: 16px;
            font-weight: 600;
            overflow-wrap: anywhere;
        }

        .badge {
            display: inline-flex;
            align-items: center;
            gap: 6px;
            padding: 5px 8px;
            border-radius: 999px;
            background: var(--vscode-badge-background);
            color: var(--vscode-badge-foreground);
            font-size: 11px;
            white-space: nowrap;
        }

        .dot {
            width: 7px;
            height: 7px;
            border-radius: 50%;
            background: var(--muted);
        }

        .status-running .dot { background: var(--success); }
        .status-starting .dot,
        .status-checking .dot,
        .status-stopping .dot { background: var(--warning); }
        .status-failed .dot { background: var(--danger); }

        .card-meta {
            margin: 16px 0;
            display: grid;
            gap: 8px;
            color: var(--muted);
            font-size: 12px;
            overflow-wrap: anywhere;
        }

        .card-meta strong {
            color: var(--vscode-foreground);
            font-weight: 500;
        }

        .card-error, .notice { color: var(--danger); }
        .card-actions { margin-top: 16px; }

        .empty {
            padding: 28px 16px;
            text-align: center;
            color: var(--muted);
            border: 1px dashed var(--border);
            border-radius: 8px;
        }

        .logs-panel { overflow: hidden; }
        .logs-toolbar { padding: 12px; border-bottom: 1px solid var(--border); }

        .log-list {
            max-height: 330px;
            overflow: auto;
            padding: 12px;
            font-family: var(--vscode-editor-font-family, monospace);
            font-size: 12px;
        }

        .log-entry {
            display: grid;
            grid-template-columns: 75px 110px minmax(0, 1fr);
            gap: 8px;
            padding: 4px 0;
            white-space: pre-wrap;
            overflow-wrap: anywhere;
        }

        .log-time, .log-project { color: var(--muted); }
        .log-stderr { color: var(--danger); }
        .log-system { color: var(--vscode-textLink-foreground); }
        .log-empty { color: var(--muted); padding: 12px 0; }

        @media (max-width: 600px) {
            body { padding: 14px; }
            .log-entry { grid-template-columns: 65px minmax(0, 1fr); }
            .log-project { display: none; }
        }
    </style>
</head>

<body>
    <header>
        <div>
            <h1>Runtime Dashboard</h1>
            <div id="workspace" class="subtitle">Loading workspace...</div>
        </div>
        <div class="toolbar">
            <button id="startAll">▶ Start All</button>
            <button id="stopAll" class="danger">■ Stop All</button>
            <button id="refresh" class="secondary">↻ Refresh</button>
        </div>
    </header>

    <div id="notice" class="notice" role="alert" hidden></div>

    <section class="summary" aria-label="Runtime summary">
        <div class="metric"><span id="countDetected" class="metric-value">0</span><span class="metric-label">Detected</span></div>
        <div class="metric"><span id="countRunning" class="metric-value">0</span><span class="metric-label">Running</span></div>
        <div class="metric"><span id="countChecking" class="metric-value">0</span><span class="metric-label">Checking Health</span></div>
        <div class="metric"><span id="countStarting" class="metric-value">0</span><span class="metric-label">Starting / Stopping</span></div>
        <div class="metric"><span id="countStopped" class="metric-value">0</span><span class="metric-label">Stopped</span></div>
        <div class="metric"><span id="countFailed" class="metric-value">0</span><span class="metric-label">Failed</span></div>
    </section>

    <section>
        <div class="section-heading">
            <h2>Detected Runtimes</h2>
            <span id="runtimeCount" class="muted">0 projects</span>
        </div>
        <div id="runtimeGrid" class="runtime-grid">
            <div class="empty">Discovering projects...</div>
        </div>
    </section>

    <section>
        <div class="section-heading">
            <h2>Runtime Logs</h2>
            <span class="muted">Live process output</span>
        </div>
        <div class="logs-panel">
            <div class="logs-toolbar">
                <label><input id="autoScroll" type="checkbox" checked> Auto-scroll</label>
                <div class="actions">
                    <button id="showLogs" class="secondary">Open Output Channel</button>
                    <button id="clearLogs" class="secondary">Clear Logs</button>
                </div>
            </div>
            <div id="logList" class="log-list" aria-live="polite">
                <div class="log-empty">No runtime logs yet.</div>
            </div>
        </div>
    </section>

    <script nonce="${nonce}">
    (function () {
        const vscode = acquireVsCodeApi();

        let projects = [];
        let processes = [];
        let logs = [];
        let stopAllInProgress = false;

        const $ = id => document.getElementById(id);

        const statusOrder = [
            'detected', 'starting', 'checking', 'running',
            'stopping', 'stopped', 'failed'
        ];

        function send(type, projectId) {
            vscode.postMessage({ type, projectId });
        }

        function escapeHtml(value) {
            return String(value ?? '').replace(/[&<>"']/g, char => ({
                '&': '&amp;',
                '<': '&lt;',
                '>': '&gt;',
                '"': '&quot;',
                "'": '&#39;'
            })[char]);
        }

        function getProcess(projectId) {
            return processes.find(item => item.project.id === projectId);
        }

        function getStatus(projectId) {
            return getProcess(projectId)?.status ?? 'detected';
        }

        function renderSummary() {
            const counts = {
                detected: 0, starting: 0, checking: 0,
                running: 0, stopping: 0, stopped: 0, failed: 0
            };

            projects.forEach(project => {
                const status = getStatus(project.id);
                counts[status] = (counts[status] ?? 0) + 1;
            });

            $('countDetected').textContent = counts.detected;
            $('countRunning').textContent = counts.running;
            $('countChecking').textContent = counts.checking;
            $('countStarting').textContent = counts.starting + counts.stopping;
            $('countStopped').textContent = counts.stopped;
            $('countFailed').textContent = counts.failed;

            const active = processes.some(item =>
                ['starting', 'checking', 'running', 'stopping', 'failed']
                    .includes(item.status)
            );

            $('stopAll').disabled = !active || stopAllInProgress;
            $('startAll').disabled = stopAllInProgress;

            $('runtimeCount').textContent =
                projects.length +
                (projects.length === 1 ? ' project' : ' projects');
        }

        function renderCards() {
            const grid = $('runtimeGrid');

            if (projects.length === 0) {
                grid.innerHTML =
                    '<div class="empty">No runnable projects detected. Open a project workspace and refresh.</div>';
                renderSummary();
                return;
            }

            const ordered = [...projects].sort((a, b) =>
                statusOrder.indexOf(getStatus(a.id)) -
                statusOrder.indexOf(getStatus(b.id))
            );

            grid.innerHTML = ordered.map(project => {
                const process = getProcess(project.id);
                const status = process?.status ?? 'detected';
                const url = process?.url;
                const pid = process?.pid;
                const error = process?.error;

                const active = [
                    'starting', 'checking', 'running'
                ].includes(status);

                const startDisabled =
                    active ||
                    status === 'stopping' ||
                    stopAllInProgress;

                const stopDisabled =
                    (!active && status !== 'stopping' && status !== 'failed') ||
                    stopAllInProgress;

                return \`
                    <article class="runtime-card">
                        <div class="card-top">
                            <div>
                                <div class="card-title">\${escapeHtml(project.name)}</div>
                                <div class="muted">\${escapeHtml(project.type)} · \${escapeHtml(project.manager)}</div>
                            </div>
                            <span class="badge status-\${escapeHtml(status)}">
                                <span class="dot"></span>\${escapeHtml(status.toUpperCase())}
                            </span>
                        </div>
                        <div class="card-meta">
                            <div>Directory: <strong>\${escapeHtml(project.directory)}</strong></div>
                            <div>PID: <strong>\${pid ?? 'Not available'}</strong></div>
                            <div>URL: <strong>\${url ? escapeHtml(url) : 'Not detected'}</strong></div>
                            \${error ? '<div class="card-error">' + escapeHtml(error) + '</div>' : ''}
                        </div>
                        <div class="card-actions">
                            <button data-action="start" data-id="\${escapeHtml(project.id)}" \${startDisabled ? 'disabled' : ''}>▶ Start</button>
                            <button class="danger" data-action="stop" data-id="\${escapeHtml(project.id)}" \${stopDisabled ? 'disabled' : ''}>■ Stop</button>
                            \${url ? '<button class="secondary" data-action="openUrl" data-id="' + escapeHtml(project.id) + '">Open URL</button>' : ''}
                        </div>
                    </article>
                \`;
            }).join('');

            renderSummary();
        }

        function renderLogs() {
            const list = $('logList');
            const shouldScroll = $('autoScroll').checked;

            if (logs.length === 0) {
                list.innerHTML = '<div class="log-empty">No runtime logs yet.</div>';
                return;
            }

            list.innerHTML = logs.map(log => {
                const time = new Date(log.timestamp).toLocaleTimeString();

                const streamClass = log.stream === 'stderr'
                    ? 'log-stderr'
                    : log.stream === 'system'
                        ? 'log-system'
                        : '';

                return \`
                    <div class="log-entry">
                        <span class="log-time">\${escapeHtml(time)}</span>
                        <span class="log-project">\${escapeHtml(log.projectName)}</span>
                        <span class="\${streamClass}">\${escapeHtml(log.message)}</span>
                    </div>
                \`;
            }).join('');

            if (shouldScroll) {
                list.scrollTop = list.scrollHeight;
            }
        }

        $('runtimeGrid').addEventListener('click', event => {
            const button = event.target.closest('button[data-action]');

            if (!button || button.disabled) {
                return;
            }

            const action = button.dataset.action;
            const projectId = button.dataset.id;

            if (action && projectId) {
                send(action, projectId);
            }
        });

        $('startAll').addEventListener('click', () => send('startAll'));

        $('stopAll').addEventListener('click', () => {
            if (stopAllInProgress) {
                return;
            }

            stopAllInProgress = true;
            $('stopAll').disabled = true;
            $('stopAll').textContent = 'Stopping...';

            renderCards();
            send('stopAll');
        });

        $('refresh').addEventListener('click', () => send('refresh'));
        $('clearLogs').addEventListener('click', () => send('clearLogs'));
        $('showLogs').addEventListener('click', () => send('showLogs'));

        window.addEventListener('message', event => {
            const message = event.data;

            switch (message.type) {
                case 'initialData':
                    projects = message.projects ?? [];
                    processes = message.processes ?? [];
                    logs = message.logs ?? [];

                    $('workspace').textContent =
                        message.workspaceName ?? 'Workspace';

                    $('notice').hidden = true;
                    renderCards();
                    renderLogs();
                    break;

                case 'processes':
                    processes = message.processes ?? processes;
                    renderCards();
                    break;

                case 'status':
                    renderCards();
                    break;

                case 'log':
                    if (message.log) {
                        logs.push(message.log);

                        if (logs.length > 1000) {
                            logs.splice(0, logs.length - 1000);
                        }
                    }

                    renderLogs();
                    break;

                case 'clearLogs':
                    logs = [];
                    renderLogs();
                    break;

                case 'operationStarted':
                    if (message.operation === 'stopAll') {
                        stopAllInProgress = true;
                        $('stopAll').disabled = true;
                        $('stopAll').textContent = 'Stopping...';
                        renderCards();
                    }
                    break;

                case 'operationFinished':
                    if (message.operation === 'stopAll') {
                        stopAllInProgress = false;
                        $('stopAll').textContent = '■ Stop All';
                        renderCards();
                    }
                    break;

                case 'stopAllResult':
                    $('notice').hidden = false;
                    $('notice').textContent =
                        'Stop All: ' + message.succeeded + ' succeeded, ' +
                        message.failed + ' failed. See Runtime Logs for details.';
                    break;

                case 'operationError':
                    $('notice').hidden = false;
                    $('notice').textContent = message.message;
                    break;
            }
        });

        vscode.postMessage({ type: 'refresh' });
    })();
    </script>
</body>
</html>`;
    }
}

function getNonce(): string {
    const chars =
        'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

    let result = '';

    for (let i = 0; i < 32; i++) {
        result += chars.charAt(
            Math.floor(Math.random() * chars.length)
        );
    }

    return result;
}
