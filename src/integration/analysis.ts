import * as vscode from "vscode";

import { AnalysisEngine, createDefaultRegistry } from "../core";
import type { AnalysisResult, AnalyzeOptions } from "../core";
import { createVsCodeFileSystem } from "./vscodeFileSystem";

let engine: AnalysisEngine | undefined;

/** The shared engine with Atlas's built-in adapters. */
export function getEngine(): AnalysisEngine {
    engine ??= new AnalysisEngine(createDefaultRegistry());
    return engine;
}

/**
 * Runs the universal engine on the open workspace. Returns undefined when no
 * folder is open.
 */
export async function analyzeWorkspace(
    options: Pick<AnalyzeOptions, "include" | "signal" | "onProgress"> = {},
): Promise<AnalysisResult | undefined> {
    const fileSystem = createVsCodeFileSystem();

    if (!fileSystem) {
        return undefined;
    }

    return getEngine().analyze({
        ...options,
        fileSystem,
        workspaceName: vscode.workspace.name ?? vscode.workspace.workspaceFolders?.[0]?.name ?? "workspace",
    });
}

/** Runs an analysis behind a cancellable VS Code progress notification. */
export function analyzeWithProgress(
    title: string,
    include: AnalyzeOptions["include"],
): Thenable<AnalysisResult | undefined> {
    return vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title, cancellable: true },
        async (progress, token) => {
            const controller = new AbortController();
            token.onCancellationRequested(() => controller.abort());

            let reported = 0;

            return analyzeWorkspace({
                include,
                signal: controller.signal,
                onProgress: event => {
                    const increment = ((event.step - reported) / event.totalSteps) * 100;
                    reported = event.step;
                    progress.report({ message: event.message, increment });
                },
            });
        },
    );
}
