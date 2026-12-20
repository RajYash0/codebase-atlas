import * as vscode from "vscode";
import * as path from "node:path";

import { IGNORED_DIRECTORIES } from "../core/fileIndex";
import type { WorkspaceFileSystem } from "../core/fileIndex";

/**
 * Adapts the open VS Code workspace to the core's file system contract.
 *
 * With several workspace folders every path is prefixed by the folder name,
 * matching vscode.workspace.asRelativePath, so paths stay unambiguous.
 * Returns undefined when no folder is open.
 */
export function createVsCodeFileSystem(): WorkspaceFileSystem | undefined {
    const folders = vscode.workspace.workspaceFolders;

    if (!folders || folders.length === 0) {
        return undefined;
    }

    const prefixed = folders.length > 1;
    const exclude = `**/{${IGNORED_DIRECTORIES.join(",")}}/**`;

    const locate = (relativePath: string): vscode.Uri => {
        if (prefixed) {
            const folder = folders.find(candidate => relativePath.startsWith(`${candidate.name}/`));

            if (folder) {
                return vscode.Uri.joinPath(folder.uri, relativePath.slice(folder.name.length + 1));
            }
        }

        return vscode.Uri.joinPath(folders[0].uri, relativePath);
    };

    return {
        async listFiles(signal, limit) {
            const source = new vscode.CancellationTokenSource();
            const cancel = (): void => source.cancel();

            signal.addEventListener("abort", cancel, { once: true });

            try {
                const files: string[] = [];

                for (const folder of folders) {
                    const uris = await vscode.workspace.findFiles(
                        new vscode.RelativePattern(folder, "**/*"),
                        exclude,
                        limit,
                        source.token,
                    );

                    for (const uri of uris) {
                        const relative = path
                            .relative(folder.uri.fsPath, uri.fsPath)
                            .split(path.sep)
                            .join("/");

                        files.push(prefixed ? `${folder.name}/${relative}` : relative);
                    }
                }

                return files;
            } finally {
                signal.removeEventListener("abort", cancel);
                source.dispose();
            }
        },

        async readText(relativePath) {
            const bytes = await vscode.workspace.fs.readFile(locate(relativePath));
            return Buffer.from(bytes).toString("utf8");
        },
    };
}
