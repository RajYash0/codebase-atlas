import * as vscode from "vscode";
import * as path from "node:path";

import { discoverSpringEndpoints } from "./springBootAdapter";
import type { DiscoveryFile } from "./discoveryManager";
import type { ApiDiscoveryResult } from "../types";

export interface SourceFileSystem {
    hasWorkspace(): boolean;
    findJavaFiles(): Promise<DiscoveryFile[]>;
    readFile(uri: vscode.Uri): PromiseLike<Uint8Array>;
}

const MAX_JAVA_FILES = 5000;
const MAX_FILE_BYTES = 1024 * 1024;
const READ_BATCH_SIZE = 25;

const IGNORED_DIRECTORIES = [
    "node_modules",
    ".git",
    "dist",
    "build",
    "out",
    "target",
    "coverage",
    ".gradle",
    ".idea",
];

function toRelativePath(uri: vscode.Uri): string {
    const folder = vscode.workspace.getWorkspaceFolder(uri);

    if (!folder) {
        return uri.fsPath;
    }

    return path
        .relative(folder.uri.fsPath, uri.fsPath)
        .split(path.sep)
        .join("/");
}

function createDefaultFileSystem(): SourceFileSystem {
    return {
        hasWorkspace: () =>
            Boolean(vscode.workspace.workspaceFolders?.length),

        findJavaFiles: async () => {
            const files = await vscode.workspace.findFiles(
                "**/*.java",
                `**/{${IGNORED_DIRECTORIES.join(",")}}/**`,
                MAX_JAVA_FILES,
            );

            return files.map(uri => ({
                uri,
                relativePath: toRelativePath(uri),
            }));
        },

        readFile: uri => vscode.workspace.fs.readFile(uri),
    };
}

/**
 * Discovers Spring Boot endpoints by statically parsing Java sources.
 *
 * This is a source-level scan, not Java semantic analysis. It never
 * compiles or runs the project.
 */
export class SpringDiscovery {
    private readonly fileSystem: SourceFileSystem;

    public constructor(fileSystem?: SourceFileSystem) {
        this.fileSystem = fileSystem ?? createDefaultFileSystem();
    }

    public async discoverWorkspace(
        isCancelled: () => boolean = () => false,
    ): Promise<ApiDiscoveryResult> {
        const result: ApiDiscoveryResult = {
            endpoints: [],
            sourceFiles: [],
            warnings: [],
            discoveredAt: Date.now(),
        };

        if (!this.fileSystem.hasWorkspace()) {
            return result;
        }

        let files: DiscoveryFile[];

        try {
            files = await this.fileSystem.findJavaFiles();
        } catch (error: unknown) {
            result.warnings.push(
                `Java source discovery failed: ${
                    error instanceof Error ? error.message : String(error)
                }`,
            );
            return result;
        }

        for (let i = 0; i < files.length; i += READ_BATCH_SIZE) {
            if (isCancelled()) {
                result.warnings.push("Discovery was cancelled before completion.");
                break;
            }

            const batch = files.slice(i, i + READ_BATCH_SIZE);

            const parsed = await Promise.all(
                batch.map(file => this.scanFile(file)),
            );

            for (const item of parsed) {
                result.warnings.push(...item.warnings);

                if (item.endpoints.length > 0) {
                    result.endpoints.push(...item.endpoints);
                    result.sourceFiles.push(item.filePath);
                }
            }
        }

        if (files.length >= MAX_JAVA_FILES) {
            result.warnings.push(
                `The Java scan reached its ${MAX_JAVA_FILES}-file limit. ` +
                "Some controllers may not have been scanned.",
            );
        }

        result.discoveredAt = Date.now();
        return result;
    }

    private async scanFile(file: DiscoveryFile): Promise<{
        filePath: string;
        endpoints: ApiDiscoveryResult["endpoints"];
        warnings: string[];
    }> {
        try {
            const bytes = await this.fileSystem.readFile(file.uri);

            if (bytes.byteLength > MAX_FILE_BYTES) {
                return {
                    filePath: file.relativePath,
                    endpoints: [],
                    warnings: [
                        `Skipped ${file.relativePath}: file is larger than 1 MB.`,
                    ],
                };
            }

            const content = Buffer.from(bytes).toString("utf8");

            // Cheap pre-filter so ordinary classes are not parsed.
            if (!/@(?:Rest)?Controller\b/.test(content)) {
                return { filePath: file.relativePath, endpoints: [], warnings: [] };
            }

            const { endpoints, warnings } = discoverSpringEndpoints(
                content,
                file.relativePath,
            );

            return { filePath: file.relativePath, endpoints, warnings };
        } catch (error: unknown) {
            return {
                filePath: file.relativePath,
                endpoints: [],
                warnings: [
                    `Could not read ${file.relativePath}: ${
                        error instanceof Error ? error.message : String(error)
                    }`,
                ],
            };
        }
    }
}
