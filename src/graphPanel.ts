import * as vscode from 'vscode';
import * as path from 'node:path';

import { buildGraphModel } from './graph/graphModel';
import type { GraphModel, GraphProjectInput } from './graph/graphModel';
import type { Dependency } from './dependencyAnalyzer';
import { createNonce, renderWebviewHtml } from './ui/webviewHtml';
import { getGraphBody } from './graph/graphHtml';

/** Everything the graph needs from the analysis engine. */
export interface GraphSource {
    dependencies: Dependency[];
    projects: GraphProjectInput[];
    workspaceName: string;
}

export type GraphSourceLoader = () => Promise<GraphSource>;

const MAX_EXPORT_BYTES = 64 * 1024 * 1024;

let currentPanel: vscode.WebviewPanel | undefined;
let currentLoader: GraphSourceLoader | undefined;

/**
 * Opens (or reveals) the architecture graph. The loader runs whenever the
 * webview is ready and again when the user presses Refresh.
 */
export function showGraphPanel(
    extensionUri: vscode.Uri,
    loader: GraphSourceLoader
): vscode.WebviewPanel {
    currentLoader = loader;

    if (currentPanel) {
        currentPanel.reveal(vscode.ViewColumn.One);
        void pushModel(currentPanel);
        return currentPanel;
    }

    const mediaRoot = vscode.Uri.joinPath(extensionUri, 'media', 'graph');

    const panel = vscode.window.createWebviewPanel(
        'codebaseAtlasGraph',
        'Codebase Atlas: Architecture Graph',
        vscode.ViewColumn.One,
        {
            enableScripts: true,
            retainContextWhenHidden: true,
            localResourceRoots: [mediaRoot]
        }
    );

    panel.iconPath = new vscode.ThemeIcon('type-hierarchy');
    panel.webview.html = getHtml(panel.webview, mediaRoot);

    panel.webview.onDidReceiveMessage(
        (message: unknown) => {
            void handleMessage(panel, message);
        }
    );

    panel.onDidDispose(() => {
        if (currentPanel === panel) {
            currentPanel = undefined;
        }
    });

    currentPanel = panel;
    return panel;
}

async function pushModel(panel: vscode.WebviewPanel): Promise<void> {
    if (!currentLoader) {
        return;
    }

    try {
        const source = await currentLoader();
        const model: GraphModel = buildGraphModel(
            source.dependencies,
            source.projects,
            source.workspaceName
        );

        await panel.webview.postMessage({ type: 'model', model });
    } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);

        void vscode.window.showErrorMessage(
            `Codebase Atlas: Failed to generate the architecture graph. ${reason}`
        );
    }
}

interface GraphMessage {
    command?: unknown;
    filePath?: unknown;
    format?: unknown;
    data?: unknown;
}

async function handleMessage(
    panel: vscode.WebviewPanel,
    raw: unknown
): Promise<void> {
    if (typeof raw !== 'object' || raw === null) {
        return;
    }

    const message = raw as GraphMessage;

    switch (message.command) {
        case 'ready':
            await pushModel(panel);
            return;

        case 'refresh':
            await pushModel(panel);
            void panel.webview.postMessage({
                type: 'toast',
                text: 'Graph refreshed.'
            });
            return;

        case 'openFile': {
            const uri = resolveWorkspaceFile(message.filePath);

            if (!uri) {
                return;
            }

            try {
                const document = await vscode.workspace.openTextDocument(uri);
                await vscode.window.showTextDocument(document, {
                    viewColumn: vscode.ViewColumn.Beside,
                    preview: true
                });
            } catch {
                vscode.window.showErrorMessage(
                    `Codebase Atlas: Could not open ${String(message.filePath)}.`
                );
            }

            return;
        }

        case 'reveal': {
            const uri = resolveWorkspaceFile(message.filePath);

            if (uri) {
                await vscode.commands.executeCommand('revealInExplorer', uri);
            }

            return;
        }

        case 'copyPath': {
            if (resolveWorkspaceFile(message.filePath)) {
                await vscode.env.clipboard.writeText(String(message.filePath));
                void panel.webview.postMessage({
                    type: 'toast',
                    text: 'Path copied to the clipboard.'
                });
            }

            return;
        }

        case 'export':
            await exportGraph(message);
            return;

        default:
            return;
    }
}

/**
 * Maps a workspace-relative path from the webview to a file inside the
 * workspace. Rejects absolute paths and traversal. With several workspace
 * folders the analysis prefixes paths with the folder name.
 */
function resolveWorkspaceFile(value: unknown): vscode.Uri | undefined {
    if (typeof value !== 'string' || value.length === 0) {
        return undefined;
    }

    const folders = vscode.workspace.workspaceFolders;

    if (!folders || folders.length === 0) {
        vscode.window.showErrorMessage('Codebase Atlas: No workspace is open.');
        return undefined;
    }

    if (
        path.posix.isAbsolute(value) ||
        path.win32.isAbsolute(value) ||
        value.split(/[\\/]/).includes('..')
    ) {
        vscode.window.showErrorMessage('Codebase Atlas: Invalid file path.');
        return undefined;
    }

    let folder = folders[0];
    let relative = value;

    if (folders.length > 1) {
        const owner = folders.find(candidate =>
            value.startsWith(`${candidate.name}/`)
        );

        if (owner) {
            folder = owner;
            relative = value.slice(owner.name.length + 1);
        }
    }

    return vscode.Uri.joinPath(folder.uri, ...relative.split(/[\\/]/));
}

async function exportGraph(message: GraphMessage): Promise<void> {
    const format = message.format === 'png' ? 'png' : 'svg';

    if (
        typeof message.data !== 'string' ||
        message.data.length === 0 ||
        message.data.length > MAX_EXPORT_BYTES
    ) {
        return;
    }

    const folder = vscode.workspace.workspaceFolders?.[0]?.uri;
    const defaultName = `architecture-graph.${format}`;

    const target = await vscode.window.showSaveDialog({
        defaultUri: folder
            ? vscode.Uri.joinPath(folder, defaultName)
            : undefined,
        filters: format === 'png'
            ? { 'PNG image': ['png'] }
            : { 'SVG image': ['svg'] },
        saveLabel: 'Export graph'
    });

    if (!target) {
        return;
    }

    const bytes = format === 'png'
        ? Buffer.from(message.data, 'base64')
        : Buffer.from(message.data, 'utf8');

    await vscode.workspace.fs.writeFile(target, bytes);

    const choice = await vscode.window.showInformationMessage(
        `Codebase Atlas: Graph exported to ${path.basename(target.fsPath)}.`,
        'Open'
    );

    if (choice === 'Open') {
        await vscode.commands.executeCommand('vscode.open', target);
    }
}

function getHtml(
    webview: vscode.Webview,
    mediaRoot: vscode.Uri
): string {
    const asset = (name: string): string =>
        webview.asWebviewUri(vscode.Uri.joinPath(mediaRoot, name)).toString();

    return renderWebviewHtml({
        title: 'Codebase Atlas Architecture Graph',
        cspSource: webview.cspSource,
        nonce: createNonce(),
        styleUri: asset('graph.css'),
        scriptUri: asset('graph.js'),
        body: getGraphBody()
    });
}
