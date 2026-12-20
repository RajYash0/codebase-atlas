import * as vscode from "vscode";
import * as path from "node:path";
import { randomBytes } from "node:crypto";

import type { ApiDiscoveryService } from "../discovery/apiDiscoveryService";
import {
    DEFAULT_TIMEOUT_MS,
    MAX_TIMEOUT_MS,
    MIN_TIMEOUT_MS,
    RequestError,
    buildHeaders,
    buildRequestUrl,
    executeRequest,
} from "../requests/requestExecutor";
import type { ApiRequestInput, NameValue } from "../requests/requestExecutor";
import { assessRequest } from "../requests/requestSafety";
import type {
    ApiDiscoveryResult,
    ApiEndpoint,
    SourceLocation,
} from "../types";

const DEFAULT_BASE_URL = "http://localhost:8080";

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readNameValues(value: unknown): NameValue[] {
    if (!Array.isArray(value)) {
        return [];
    }

    return value.flatMap(item =>
        isRecord(item) &&
        typeof item.name === "string" &&
        typeof item.value === "string"
            ? [{ name: item.name, value: item.value }]
            : [],
    );
}

function readStringRecord(value: unknown): Record<string, string> {
    const result: Record<string, string> = {};

    if (isRecord(value)) {
        for (const [key, entry] of Object.entries(value)) {
            if (typeof entry === "string") {
                result[key] = entry;
            }
        }
    }

    return result;
}

/**
 * The API Explorer webview.
 *
 * The extension host owns all behaviour: scanning, confirmation prompts and
 * network requests. The webview only displays data and forwards user intent,
 * and every message it sends is validated here.
 */
export class ApiExplorerPanel {
    private static current: ApiExplorerPanel | undefined;

    private result: ApiDiscoveryResult | undefined;
    private endpoints = new Map<string, ApiEndpoint>();
    private readonly inFlight = new Map<string, AbortController>();
    private scanGeneration = 0;
    private scanController: AbortController | undefined;
    private disposed = false;
    private readonly disposables: vscode.Disposable[] = [];

    private constructor(
        private readonly panel: vscode.WebviewPanel,
        private readonly extensionUri: vscode.Uri,
        private readonly service: ApiDiscoveryService,
    ) {
        this.panel.webview.html = this.renderHtml();

        this.disposables.push(
            this.panel.onDidDispose(() => this.dispose()),
            this.panel.webview.onDidReceiveMessage((message: unknown) =>
                void this.handleMessage(message),
            ),
            vscode.workspace.onDidGrantWorkspaceTrust(() => this.postState()),
        );
    }

    /** Opens the explorer, or reveals it if it is already open. */
    public static show(
        context: vscode.ExtensionContext,
        service: ApiDiscoveryService,
        options: { rescan?: boolean } = {},
    ): ApiExplorerPanel {
        if (ApiExplorerPanel.current) {
            ApiExplorerPanel.current.panel.reveal(vscode.ViewColumn.Active);

            if (options.rescan) {
                void ApiExplorerPanel.current.rescan();
            }

            return ApiExplorerPanel.current;
        }

        const panel = vscode.window.createWebviewPanel(
            "codebaseAtlas.apiExplorer",
            "API Explorer",
            vscode.ViewColumn.Active,
            {
                enableScripts: true,
                retainContextWhenHidden: true,
                localResourceRoots: [
                    vscode.Uri.joinPath(context.extensionUri, "media", "apiExplorer"),
                ],
            },
        );

        ApiExplorerPanel.current = new ApiExplorerPanel(
            panel,
            context.extensionUri,
            service,
        );

        return ApiExplorerPanel.current;
    }

    /** Adds a user-selected specification to the explorer. */
    public async addSpecification(file: vscode.Uri): Promise<void> {
        this.post({ type: "scanning", value: true });

        try {
            this.setResult(await this.service.addSpecification(file, this.result));
        } finally {
            this.post({ type: "scanning", value: false });
        }
    }

    public get latestResult(): ApiDiscoveryResult | undefined {
        return this.result;
    }

    // ---------- scanning ----------

    private async rescan(): Promise<void> {
        // A newer scan supersedes (and cancels) any scan still running.
        this.scanController?.abort();
        const controller = new AbortController();
        this.scanController = controller;
        const generation = ++this.scanGeneration;
        this.post({ type: "scanning", value: true });

        try {
            const result = await this.service.discoverWorkspace(controller.signal);

            if (!this.disposed && generation === this.scanGeneration) {
                this.setResult(result);
            }
        } catch (error: unknown) {
            void vscode.window.showErrorMessage(
                `API discovery failed: ${
                    error instanceof Error ? error.message : String(error)
                }`,
            );
        } finally {
            if (generation === this.scanGeneration) {
                this.post({ type: "scanning", value: false });
            }
        }
    }

    private setResult(result: ApiDiscoveryResult): void {
        this.result = result;
        this.endpoints = new Map(result.endpoints.map(e => [e.id, e]));
        this.postState();
    }

    private postState(): void {
        const config = vscode.workspace.getConfiguration("codebase-atlas.apiExplorer");

        this.post({
            type: "state",
            endpoints: this.result?.endpoints ?? [],
            warnings: this.result?.warnings ?? [],
            sourceFiles: this.result?.sourceFiles ?? [],
            discoveredAt: this.result?.discoveredAt,
            trusted: vscode.workspace.isTrusted,
            defaults: {
                baseUrl: config.get<string>("defaultBaseUrl", DEFAULT_BASE_URL),
                timeoutSeconds: this.getTimeoutMs() / 1000,
            },
        });
    }

    // ---------- messages ----------

    private async handleMessage(message: unknown): Promise<void> {
        if (!isRecord(message) || typeof message.type !== "string") {
            return;
        }

        switch (message.type) {
            case "ready":
                if (this.result) {
                    this.postState();
                } else {
                    await this.rescan();
                }
                break;

            case "rescan":
                await this.rescan();
                break;

            case "selectSpec":
                await this.pickSpecification();
                break;

            case "openSource":
                await this.openSource(message);
                break;

            case "send":
                await this.send(message);
                break;

            case "cancel":
                if (typeof message.id === "string") {
                    this.inFlight.get(message.id)?.abort();
                }
                break;
        }
    }

    private async pickSpecification(): Promise<void> {
        const selected = await vscode.window.showOpenDialog({
            canSelectFiles: true,
            canSelectFolders: false,
            canSelectMany: false,
            filters: { "API Specifications": ["json", "yaml", "yml"] },
            title: "Select an OpenAPI Specification",
        });

        if (selected && selected.length > 0) {
            await this.addSpecification(selected[0]);
        }
    }

    private async openSource(message: Record<string, unknown>): Promise<void> {
        const endpoint =
            typeof message.id === "string"
                ? this.endpoints.get(message.id)
                : undefined;

        if (!endpoint || typeof message.filePath !== "string") {
            return;
        }

        // Only locations that discovery reported for this endpoint may be opened.
        const known: SourceLocation[] = [
            ...(endpoint.source ? [endpoint.source] : []),
            ...(endpoint.corroboratedBy ?? []).map(c => c.location),
        ];

        const location = known.find(l => l.filePath === message.filePath);

        if (!location) {
            return;
        }

        const uri = await this.resolveWorkspaceFile(location.filePath);

        try {
            const line = Math.max((location.line ?? 1) - 1, 0);
            const position = new vscode.Position(line, 0);

            await vscode.window.showTextDocument(uri, {
                selection: new vscode.Range(position, position),
                preview: true,
            });
        } catch {
            void vscode.window.showWarningMessage(
                `Could not open ${location.filePath}. It may have moved since the last scan.`,
            );
        }
    }

    private async resolveWorkspaceFile(filePath: string): Promise<vscode.Uri> {
        if (path.isAbsolute(filePath)) {
            return vscode.Uri.file(filePath);
        }

        const folders = vscode.workspace.workspaceFolders ?? [];

        for (const folder of folders) {
            const candidate = vscode.Uri.joinPath(folder.uri, filePath);

            try {
                await vscode.workspace.fs.stat(candidate);
                return candidate;
            } catch {
                // Try the next workspace folder.
            }
        }

        return folders.length > 0
            ? vscode.Uri.joinPath(folders[0].uri, filePath)
            : vscode.Uri.file(filePath);
    }

    // ---------- request execution ----------

    private getTimeoutMs(): number {
        const seconds = vscode.workspace
            .getConfiguration("codebase-atlas.apiExplorer")
            .get<number>("requestTimeoutSeconds", DEFAULT_TIMEOUT_MS / 1000);

        const ms = Number.isFinite(seconds) ? seconds * 1000 : DEFAULT_TIMEOUT_MS;

        return Math.min(Math.max(ms, MIN_TIMEOUT_MS), MAX_TIMEOUT_MS);
    }

    /**
     * Handles an explicit "Send" action. The method and route always come
     * from the discovered endpoint, never from the webview.
     */
    private async send(message: Record<string, unknown>): Promise<void> {
        const id = typeof message.id === "string" ? message.id : undefined;
        const endpoint = id ? this.endpoints.get(id) : undefined;

        if (!id || !endpoint) {
            return;
        }

        const fail = (text: string): void =>
            this.post({ type: "requestError", id, message: text });

        if (!vscode.workspace.isTrusted) {
            fail("Requests are disabled in an untrusted workspace.");
            return;
        }

        if (this.inFlight.has(id)) {
            return;
        }

        const input: ApiRequestInput = {
            method: endpoint.method,
            baseUrl: typeof message.baseUrl === "string" ? message.baseUrl : "",
            pathTemplate: endpoint.path,
            pathParams: readStringRecord(message.pathParams),
            query: readNameValues(message.query),
            headers: readNameValues(message.headers),
            body: typeof message.body === "string" ? message.body : undefined,
        };

        let url: URL;

        try {
            url = buildRequestUrl(input);
            buildHeaders(input.headers);
        } catch (error: unknown) {
            fail(error instanceof Error ? error.message : String(error));
            return;
        }

        const safety = assessRequest(
            endpoint.method,
            url,
            input.headers.map(header => header.name),
        );

        if (safety.requiresConfirmation) {
            // The query string and headers are deliberately left out of the prompt.
            const choice = await vscode.window.showWarningMessage(
                `Send ${endpoint.method} ${url.origin}${url.pathname}?`,
                { modal: true, detail: safety.reasons.join("\n\n") },
                "Send Request",
            );

            if (choice !== "Send Request") {
                this.post({ type: "requestDeclined", id });
                return;
            }
        }

        const controller = new AbortController();
        this.inFlight.set(id, controller);
        this.post({ type: "sending", id });

        try {
            const result = await executeRequest(input, {
                timeoutMs: this.getTimeoutMs(),
                signal: controller.signal,
            });

            this.post({ type: "response", id, result });
        } catch (error: unknown) {
            fail(
                error instanceof RequestError
                    ? error.message
                    : "The request failed unexpectedly.",
            );
        } finally {
            this.inFlight.delete(id);
        }
    }

    // ---------- plumbing ----------

    private post(message: unknown): void {
        if (!this.disposed) {
            void this.panel.webview.postMessage(message);
        }
    }

    private renderHtml(): string {
        const webview = this.panel.webview;
        const nonce = randomBytes(16).toString("base64");

        const asset = (name: string): vscode.Uri =>
            webview.asWebviewUri(
                vscode.Uri.joinPath(this.extensionUri, "media", "apiExplorer", name),
            );

        return `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta http-equiv="Content-Security-Policy"
        content="default-src 'none'; style-src ${webview.cspSource}; script-src 'nonce-${nonce}';">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <link rel="stylesheet" href="${asset("main.css")}">
    <title>API Explorer</title>
</head>
<body>
    <div class="toolbar">
        <h1>API Explorer</h1>
        <input id="filter" class="search" type="search" placeholder="Filter by path, method, tag or file" aria-label="Filter endpoints" spellcheck="false">
        <div id="method-chips" class="chips" role="group" aria-label="Filter by method"></div>
        <button id="rescan" class="secondary">Rescan</button>
        <button id="add-spec" class="secondary">Add specification…</button>
        <span id="scan-status" role="status"></span>
    </div>
    <div id="progress" hidden></div>
    <div id="warnings" hidden></div>
    <div class="main">
        <nav id="list" aria-label="Discovered endpoints"></nav>
        <main id="detail"></main>
    </div>
    <script nonce="${nonce}" src="${asset("main.js")}"></script>
</body>
</html>`;
    }

    private dispose(): void {
        if (this.disposed) {
            return;
        }

        this.disposed = true;
        this.scanController?.abort();
        ApiExplorerPanel.current = undefined;

        for (const controller of this.inFlight.values()) {
            controller.abort();
        }

        this.inFlight.clear();

        for (const disposable of this.disposables) {
            disposable.dispose();
        }

        this.panel.dispose();
    }
}
