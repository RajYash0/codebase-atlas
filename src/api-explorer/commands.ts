import * as vscode from "vscode";

import { ApiDiscoveryService } from "./discovery/apiDiscoveryService";
import { ApiExplorerPanel } from "./ui/apiExplorerPanel";
import type { ApiDiscoveryResult } from "./types";

/**
 * Converts API discovery results into a readable plain-text report.
 */
export function formatDiscoveryResult(result: ApiDiscoveryResult): string {
    const lines: string[] = [];

    lines.push("CODEBASE ATLAS — API EXPLORER");
    lines.push("=".repeat(50));
    lines.push("");

    lines.push(`Total endpoints discovered: ${result.endpoints.length}`);
    lines.push(`Source files: ${result.sourceFiles.length}`);
    lines.push("");

    lines.push("DISCOVERED ENDPOINTS");
    lines.push("-".repeat(50));

    if (result.endpoints.length === 0) {
        lines.push("No API endpoints found.");
    }

    for (const endpoint of result.endpoints) {
        lines.push("");
        lines.push(`${endpoint.method} ${endpoint.path}`);

        if (endpoint.summary) {
            lines.push(`  Summary: ${endpoint.summary}`);
        }

        lines.push(`  Framework: ${endpoint.framework}`);
        lines.push(`  Discovered from: ${endpoint.discoverySource}`);
        lines.push(`  Confidence: ${endpoint.confidence}`);

        if (endpoint.source) {
            const line = endpoint.source.line ? `:${endpoint.source.line}` : "";
            lines.push(`  File: ${endpoint.source.filePath}${line}`);
        }

        for (const other of endpoint.corroboratedBy ?? []) {
            const line = other.location.line ? `:${other.location.line}` : "";
            lines.push(`  Also defined in: ${other.location.filePath}${line}`);
        }

        for (const note of endpoint.notes ?? []) {
            lines.push(`  Note: ${note}`);
        }
    }

    lines.push("");
    lines.push("SOURCE FILES");
    lines.push("-".repeat(50));

    for (const file of result.sourceFiles) {
        lines.push(file);
    }

    if (result.warnings.length > 0) {
        lines.push("");
        lines.push("WARNINGS");
        lines.push("-".repeat(50));

        for (const warning of result.warnings) {
            lines.push(`- ${warning}`);
        }
    }

    return lines.join("\n");
}

/**
 * Registers API Explorer commands.
 */
export function registerApiExplorerCommands(
    context: vscode.ExtensionContext
): void {
    const service = new ApiDiscoveryService();

    // Opens the explorer; it scans the workspace the first time it opens.
    const openCommand = vscode.commands.registerCommand(
        "codebase-atlas.openApiExplorer",
        () => {
            ApiExplorerPanel.show(context, service);
        }
    );

    // Opens the explorer and rescans the workspace.
    const scanCommand = vscode.commands.registerCommand(
        "codebase-atlas.scanApiSpecifications",
        () => {
            ApiExplorerPanel.show(context, service, { rescan: true });
        }
    );

    // Lets the user add an OpenAPI document that scanning did not find.
    const selectCommand = vscode.commands.registerCommand(
        "codebase-atlas.selectApiSpecification",
        async () => {
            const selected = await vscode.window.showOpenDialog({
                canSelectFiles: true,
                canSelectFolders: false,
                canSelectMany: false,
                filters: {
                    "API Specifications": ["json", "yaml", "yml"]
                },
                title: "Select an OpenAPI Specification"
            });

            if (!selected || selected.length === 0) {
                return;
            }

            const panel = ApiExplorerPanel.show(context, service);
            await panel.addSpecification(selected[0]);
        }
    );

    // Plain-text report of the most recent results.
    const reportCommand = vscode.commands.registerCommand(
        "codebase-atlas.showApiReport",
        async () => {
            const panel = ApiExplorerPanel.show(context, service);
            let result = panel.latestResult;

            if (!result) {
                try {
                    result = await service.discoverWorkspace();
                } catch (error) {
                    vscode.window.showErrorMessage(
                        `API discovery failed: ${
                            error instanceof Error ? error.message : String(error)
                        }`
                    );
                    return;
                }
            }

            const document = await vscode.workspace.openTextDocument({
                content: formatDiscoveryResult(result),
                language: "plaintext"
            });

            await vscode.window.showTextDocument(document, { preview: false });
        }
    );

    context.subscriptions.push(
        openCommand,
        scanCommand,
        selectCommand,
        reportCommand
    );
}
