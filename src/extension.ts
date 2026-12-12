import * as vscode from 'vscode';

import { analyzeProject } from './projectAnalyzer';
import { analyzeDependencies } from './dependencyAnalyzer';
import { createGraphPanel } from './graphPanel';

import { detectRuntimeProjects } from './runtime/runtimeDetector';
import { ProcessManager } from './runtime/processManager';
import { RuntimeDashboardProvider } from './runtime/dashboardProvider';
import { registerApiExplorerCommands } from "./api-explorer/commands";

import type {
    RuntimeProject,
    RuntimeStatus
} from './runtime/runtimeTypes';

let runtimeManager: ProcessManager | undefined;
let runtimeDashboard: RuntimeDashboardProvider | undefined;

/**
 * Get a readable error message from an unknown error value.
 */
function getErrorMessage(error: unknown): string {
    return error instanceof Error
        ? error.message
        : String(error);
}

/**
 * Get the active workspace folder.
 *
 * This extension currently operates on the first workspace folder.
 */
function getWorkspaceFolder(): vscode.WorkspaceFolder | undefined {
    return vscode.workspace.workspaceFolders?.[0];
}

/**
 * Display a warning when no workspace is open.
 */
function warnNoWorkspace(): void {
    void vscode.window.showWarningMessage(
        'Codebase Atlas: Open a workspace folder first.'
    );
}

/**
 * Detect technologies used in the currently opened workspace.
 */
async function detectProjectTechnologies(): Promise<string[]> {
    const technologies = new Set<string>();

    const packageFiles = await vscode.workspace.findFiles(
        '**/package.json',
        '**/{node_modules,.git,dist,build,out,.next,target}/**'
    );

    for (const file of packageFiles) {
        try {
            const content = await vscode.workspace.fs.readFile(file);

            const packageJson: {
                dependencies?: Record<string, string>;
                devDependencies?: Record<string, string>;
                peerDependencies?: Record<string, string>;
            } = JSON.parse(
                Buffer.from(content).toString('utf8')
            );

            const dependencies = {
                ...packageJson.dependencies,
                ...packageJson.devDependencies,
                ...packageJson.peerDependencies
            };

            if (dependencies.react) {
                technologies.add('React');
            }

            if (dependencies.next) {
                technologies.add('Next.js');
            }

            if (dependencies.express) {
                technologies.add('Express');
            }

            if (dependencies.vite) {
                technologies.add('Vite');
            }
        } catch (error) {
            console.error(
                `[Codebase Atlas] Could not read ${file.fsPath}:`,
                getErrorMessage(error)
            );
        }
    }

    const pomFiles = await vscode.workspace.findFiles(
        '**/pom.xml',
        '**/{node_modules,.git,dist,build,out,target}/**'
    );

    for (const file of pomFiles) {
        try {
            const content = await vscode.workspace.fs.readFile(file);
            const pomContent = Buffer.from(content).toString('utf8');

            if (pomContent.includes('spring-boot')) {
                technologies.add('Spring Boot');
            }

            if (pomContent.includes('spring-boot-starter-web')) {
                technologies.add('Spring Web');
            }
        } catch (error) {
            console.error(
                `[Codebase Atlas] Could not read ${file.fsPath}:`,
                getErrorMessage(error)
            );
        }
    }

    return [...technologies].sort();
}

/**
 * Detect runnable projects in the current workspace.
 */
async function getRuntimeProjects(): Promise<RuntimeProject[]> {
    const workspace = getWorkspaceFolder();

    if (!workspace) {
        warnNoWorkspace();
        return [];
    }

    return detectRuntimeProjects(workspace.uri.fsPath);
}

/**
 * Register runtime process event listeners and the output channel.
 */
function registerRuntimeEvents(
    context: vscode.ExtensionContext,
    manager: ProcessManager
): vscode.OutputChannel {
    const outputChannel = vscode.window.createOutputChannel(
        'Codebase Atlas Runtime'
    );

    context.subscriptions.push(outputChannel);

    manager.on('log', event => {
        const timestamp = event.timestamp.toLocaleTimeString();

        outputChannel.appendLine(
            `[${timestamp}] [${event.projectName}] [${event.stream}] ${event.message.trimEnd()}`
        );
    });

    manager.on('status', event => {
        void vscode.window.setStatusBarMessage(
            `Codebase Atlas: ${event.projectName} — ${event.status}`,
            3000
        );
    });

    manager.on('managerError', error => {
        const message = getErrorMessage(error);

        outputChannel.appendLine(
            `[${new Date().toLocaleTimeString()}] [Runtime Manager Error] ${message}`
        );
    });

    return outputChannel;
}

/**
 * Create quick-pick items for detected runtime projects.
 */
function createRuntimeQuickPickItems(
    projects: RuntimeProject[]
): Array<{
    label: string;
    description: string;
    detail: string;
    project: RuntimeProject;
}> {
    return projects.map(project => ({
        label: project.name,
        description: `${project.type} · ${project.manager}`,
        detail: project.directory,
        project
    }));
}

/**
 * Register runtime management commands.
 */
function registerRuntimeCommands(
    context: vscode.ExtensionContext,
    manager: ProcessManager,
    outputChannel: vscode.OutputChannel
): void {
    context.subscriptions.push(
        vscode.commands.registerCommand(
            'codebase-atlas.detectRuntimes',
            async () => {
                try {
                    const projects = await getRuntimeProjects();

                    if (projects.length === 0) {
                        vscode.window.showInformationMessage(
                            'Codebase Atlas: No runnable projects detected.'
                        );
                        return;
                    }

                    const selected = await vscode.window.showQuickPick(
                        createRuntimeQuickPickItems(projects),
                        {
                            placeHolder: 'Detected runnable projects',
                            matchOnDescription: true,
                            matchOnDetail: true
                        }
                    );

                    if (selected) {
                        vscode.window.showInformationMessage(
                            `Detected ${projects.length} runtime project(s). Selected: ${selected.project.name}`
                        );
                    }
                } catch (error) {
                    vscode.window.showErrorMessage(
                        `Runtime detection failed: ${getErrorMessage(error)}`
                    );
                }
            }
        )
    );

    context.subscriptions.push(
        vscode.commands.registerCommand(
            'codebase-atlas.startRuntime',
            async () => {
                try {
                    const projects = await getRuntimeProjects();

                    if (projects.length === 0) {
                        vscode.window.showInformationMessage(
                            'Codebase Atlas: No runnable projects were detected.'
                        );
                        return;
                    }

                    const selected = await vscode.window.showQuickPick(
                        createRuntimeQuickPickItems(projects),
                        {
                            placeHolder: 'Select a project to start',
                            matchOnDescription: true,
                            matchOnDetail: true
                        }
                    );

                    if (!selected) {
                        return;
                    }

                    await manager.start(selected.project);

                    outputChannel.show(true);

                    vscode.window.showInformationMessage(
                        `Start request submitted for ${selected.project.name}. Check the runtime dashboard for its status.`
                    );
                } catch (error) {
                    vscode.window.showErrorMessage(
                        `Could not start runtime: ${getErrorMessage(error)}`
                    );
                }
            }
        )
    );

    context.subscriptions.push(
        vscode.commands.registerCommand(
            'codebase-atlas.stopRuntime',
            async () => {
                const processes = manager.getProcesses().filter(item =>
                    item.status === 'starting' ||
                    item.status === 'checking' ||
                    item.status === 'running' ||
                    item.status === 'stopping'
                );

                if (processes.length === 0) {
                    vscode.window.showInformationMessage(
                        'No active runtimes were found.'
                    );
                    return;
                }

                const selected = await vscode.window.showQuickPick(
                    processes.map(item => ({
                        label: item.project.name,
                        description: item.status,
                        detail: item.project.directory,
                        projectId: item.project.id
                    })),
                    {
                        placeHolder: 'Select a runtime to stop',
                        matchOnDescription: true,
                        matchOnDetail: true
                    }
                );

                if (!selected) {
                    return;
                }

                try {
                    await manager.stop(selected.projectId);

                    vscode.window.showInformationMessage(
                        `Stop request completed for ${selected.label}.`
                    );
                } catch (error) {
                    vscode.window.showErrorMessage(
                        `Could not stop runtime: ${getErrorMessage(error)}`
                    );
                }
            }
        )
    );

    context.subscriptions.push(
        vscode.commands.registerCommand(
            'codebase-atlas.stopAllRuntimes',
            async () => {
                const processes = manager.getProcesses().filter(item =>
                    item.status === 'starting' ||
                    item.status === 'checking' ||
                    item.status === 'running' ||
                    item.status === 'stopping'
                );

                if (processes.length === 0) {
                    vscode.window.showInformationMessage(
                        'No active runtimes were found.'
                    );
                    return;
                }

                const confirmation = await vscode.window.showWarningMessage(
                    `Stop all ${processes.length} active runtime(s) managed by Codebase Atlas?`,
                    { modal: true },
                    'Stop All'
                );

                if (confirmation !== 'Stop All') {
                    return;
                }

                try {
                    await manager.stopAll();

                    vscode.window.showInformationMessage(
                        'Stop requests have been processed. Check the runtime dashboard and logs for final statuses.'
                    );
                } catch (error) {
                    outputChannel.appendLine(
                        `[Stop All Error] ${getErrorMessage(error)}`
                    );

                    vscode.window.showErrorMessage(
                        `One or more runtimes could not be stopped: ${getErrorMessage(error)}`
                    );
                }
            }
        )
    );

    context.subscriptions.push(
        vscode.commands.registerCommand(
            'codebase-atlas.showRuntimeStatus',
            async () => {
                const processes = manager.getProcesses();

                if (processes.length === 0) {
                    vscode.window.showInformationMessage(
                        'No runtimes have been started in this session.'
                    );
                    return;
                }

                const selected = await vscode.window.showQuickPick(
                    processes.map(item => ({
                        label: `${getStatusSymbol(item.status)} ${item.project.name} — ${item.status}`,
                        description: item.pid
                            ? `Launcher PID: ${item.pid}`
                            : 'No launcher PID',
                        detail: item.error ?? item.project.directory
                    })),
                    {
                        placeHolder: 'Runtime status',
                        matchOnDescription: true,
                        matchOnDetail: true
                    }
                );

                if (selected) {
                    outputChannel.show(true);
                }
            }
        )
    );

    context.subscriptions.push(
        vscode.commands.registerCommand(
            'codebase-atlas.showRuntimeLogs',
            () => {
                outputChannel.show(true);
            }
        )
    );
}

/**
 * Register the workspace scanner command.
 */
function registerWorkspaceScanner(
    context: vscode.ExtensionContext
): void {
    const command = vscode.commands.registerCommand(
        'codebase-atlas.scanWorkspace',
        async () => {
            const workspace = getWorkspaceFolder();

            if (!workspace) {
                warnNoWorkspace();
                return;
            }

            try {
                const technologies = await detectProjectTechnologies();

                const files = await vscode.workspace.findFiles(
                    '**/*',
                    '**/{node_modules,.git,dist,build,out,.next,target}/**'
                );

                const counts: Record<string, number> = {};

                for (const file of files) {
                    const fileName =
                        file.path.split(/[\\/]/).pop() ?? '';

                    if (
                        !fileName.includes('.') ||
                        fileName.startsWith('.')
                    ) {
                        continue;
                    }

                    const extension = fileName
                        .split('.')
                        .pop()
                        ?.toLowerCase();

                    if (!extension) {
                        continue;
                    }

                    counts[extension] =
                        (counts[extension] ?? 0) + 1;
                }

                const summary = Object.entries(counts)
                    .sort((a, b) => b[1] - a[1])
                    .map(([extension, count]) =>
                        `${extension}: ${count}`
                    )
                    .join('\n');

                const structure = await analyzeProject();

                const formatSection = (
                    title: string,
                    entries: string[]
                ): string[] => [
                    title,
                    '-'.repeat(title.length),
                    ...(entries.length > 0
                        ? entries.map(file => `  ${file}`)
                        : ['  None detected']),
                    ''
                ];

                const message = [
                    'CODEBASE ATLAS',
                    '==============',
                    '',
                    `Workspace: ${workspace.name}`,
                    `Files discovered: ${files.length}`,
                    '',
                    ...formatSection('FRONTEND', structure.frontend),
                    ...formatSection('BACKEND', structure.backend),
                    ...formatSection(
                        'CONFIGURATION & BUILD',
                        structure.configuration
                    ),
                    ...formatSection('TESTS', structure.tests),
                    ...formatSection(
                        'DOCUMENTATION',
                        structure.documentation
                    ),
                    ...formatSection('OTHER FILES', structure.other),
                    'DETECTED TECHNOLOGIES',
                    '---------------------',
                    ...(technologies.length > 0
                        ? technologies.map(
                            technology => `  ${technology}`
                        )
                        : ['  None detected']),
                    '',
                    'FILE EXTENSION COUNTS',
                    '---------------------',
                    summary || 'No file extensions detected.'
                ].join('\n');

                const document = await vscode.workspace.openTextDocument({
                    content: message,
                    language: 'plaintext'
                });

                await vscode.window.showTextDocument(document, {
                    preview: true
                });

                vscode.window.showInformationMessage(
                    `Codebase Atlas scanned ${files.length} files.`
                );
            } catch (error) {
                vscode.window.showErrorMessage(
                    `Workspace scan failed: ${getErrorMessage(error)}`
                );
            }
        }
    );

    context.subscriptions.push(command);
}

/**
 * Register dependency analysis.
 */
function registerDependencyAnalysis(
    context: vscode.ExtensionContext
): void {
    const command = vscode.commands.registerCommand(
        'codebase-atlas.analyzeDependencies',
        async () => {
            try {
                const dependencies = await analyzeDependencies();

                const lines = [
                    'CODEBASE ATLAS — DEPENDENCY ANALYSIS',
                    '====================================',
                    '',
                    `Dependencies discovered: ${dependencies.length}`,
                    ''
                ];

                for (const dependency of dependencies) {
                    lines.push(
                        dependency.source,
                        `  └── ${dependency.target} (${dependency.type})`,
                        ''
                    );
                }

                if (dependencies.length === 0) {
                    lines.push(
                        'No local dependencies detected.',
                        'Check that your workspace is open and contains supported source files.'
                    );
                }

                const document = await vscode.workspace.openTextDocument({
                    content: lines.join('\n'),
                    language: 'plaintext'
                });

                await vscode.window.showTextDocument(document);

                vscode.window.showInformationMessage(
                    `Codebase Atlas found ${dependencies.length} dependencies.`
                );
            } catch (error) {
                vscode.window.showErrorMessage(
                    `Dependency analysis failed: ${getErrorMessage(error)}`
                );
            }
        }
    );

    context.subscriptions.push(command);
}

/**
 * Register the architecture graph.
 */
function registerArchitectureGraph(
    context: vscode.ExtensionContext
): void {
    const command = vscode.commands.registerCommand(
        'codebase-atlas.showArchitectureGraph',
        async () => {
            try {
                const dependencies = await analyzeDependencies();

                createGraphPanel(
                    context.extensionUri,
                    dependencies
                );
            } catch (error) {
                console.error(
                    '[Codebase Atlas] Graph generation failed:',
                    error
                );

                vscode.window.showErrorMessage(
                    `Codebase Atlas: Failed to generate the architecture graph. ${getErrorMessage(error)}`
                );
            }
        }
    );

    context.subscriptions.push(command);
}

/**
 * Get an icon for a runtime status.
 */
function getStatusSymbol(status: RuntimeStatus): string {
    switch (status) {
        case 'running':
            return '$(check)';
        case 'starting':
        case 'checking':
            return '$(sync~spin)';
        case 'stopping':
            return '$(loading~spin)';
        case 'failed':
            return '$(error)';
        case 'stopped':
            return '$(circle-slash)';
        case 'detected':
            return '$(circle-outline)';
        default:
            return '$(question)';
    }
}

/**
 * Extension activation.
 */
export function activate(context: vscode.ExtensionContext): void {
    console.log('[Codebase Atlas] Extension activated.');

    context.subscriptions.push(
        vscode.commands.registerCommand(
            'codebase-atlas.helloWorld',
            () => {
                vscode.window.showInformationMessage(
                    'Hello World from Codebase Atlas!'
                );
            }
        )
    );

    // Share one process manager across commands and the dashboard.
    const manager = new ProcessManager();
    runtimeManager = manager;

    const outputChannel = registerRuntimeEvents(context, manager);

    // Create the runtime dashboard.
    const dashboard = new RuntimeDashboardProvider(
        context,
        manager
    );

    runtimeDashboard = dashboard;

    context.subscriptions.push({
        dispose: () => {
            dashboard.dispose();

            if (runtimeDashboard === dashboard) {
                runtimeDashboard = undefined;
            }
        }
    });

    // Register the runtime dashboard command.
    context.subscriptions.push(
        vscode.commands.registerCommand(
            'codebase-atlas.showRuntimeDashboard',
            async () => {
                try {
                    await dashboard.show();
                } catch (error) {
                    vscode.window.showErrorMessage(
                        `Could not open runtime dashboard: ${getErrorMessage(error)}`
                    );
                }
            }
        )
    );

    // Register existing Codebase Atlas features.
    registerWorkspaceScanner(context);
    registerRuntimeCommands(context, manager, outputChannel);
    registerDependencyAnalysis(context);
    registerArchitectureGraph(context);
    registerApiExplorerCommands(context);
}

/**
 * Extension deactivation.
 */
export function deactivate(): void {
    runtimeDashboard?.dispose();
    runtimeDashboard = undefined;

    runtimeManager?.dispose();
    runtimeManager = undefined;
}

