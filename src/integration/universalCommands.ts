import * as vscode from "vscode";

import { formatDependencyReport, formatTechnologyReport } from "../core/report";
import { analyzeWithProgress } from "./analysis";

async function showReport(content: string): Promise<void> {
    const document = await vscode.workspace.openTextDocument({ content, language: "plaintext" });
    await vscode.window.showTextDocument(document, { preview: true });
}

/** Commands added in v0.0.7 on top of the universal core. */
export function registerUniversalCommands(context: vscode.ExtensionContext): void {
    const run = async (
        title: string,
        include: { dependencies: boolean },
        format: typeof formatTechnologyReport,
    ): Promise<void> => {
        try {
            const result = await analyzeWithProgress(title, {
                ...include,
                imports: false,
                api: false,
            });

            if (!result) {
                void vscode.window.showWarningMessage(
                    "Codebase Atlas: open a folder or workspace before running this command.",
                );
                return;
            }

            await showReport(format(result));
        } catch (error: unknown) {
            void vscode.window.showErrorMessage(
                `Codebase Atlas: analysis failed. ${error instanceof Error ? error.message : String(error)}`,
            );
        }
    };

    context.subscriptions.push(
        vscode.commands.registerCommand("codebase-atlas.showTechnologies", () =>
            run("Codebase Atlas: detecting technologies", { dependencies: false }, formatTechnologyReport),
        ),
        vscode.commands.registerCommand("codebase-atlas.showPackageDependencies", () =>
            run("Codebase Atlas: reading package dependencies", { dependencies: true }, formatDependencyReport),
        ),
    );
}
