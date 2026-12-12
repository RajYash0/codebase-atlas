import * as vscode from "vscode";
import * as path from "node:path";
import { parse as parseYaml } from "yaml";

import { OpenApiAdapter } from "./openApiAdapter";

import type {
    ApiDiscoveryResult,
    ApiEndpoint,
} from "../types";

export interface DiscoveryFile {
    uri: vscode.Uri;
    relativePath: string;
}

export interface DiscoveryFileSystem {
    hasWorkspace(): boolean;
    findFiles(): Promise<DiscoveryFile[]>;
    readFile(uri: vscode.Uri): PromiseLike<Uint8Array>;
}

/**
 * Discovers OpenAPI specifications in a VS Code workspace.
 *
 * Filesystem operations are injected to make the manager testable.
 * The default implementation uses the actual VS Code workspace APIs.
 */
export class DiscoveryManager {
    private readonly adapter: OpenApiAdapter;
    private readonly fileSystem: DiscoveryFileSystem;

    private readonly ignoredDirectories = [
        "node_modules",
        ".git",
        "dist",
        "build",
        "out",
        ".next",
        "target",
        "coverage",
    ];

    public constructor(
    adapter = new OpenApiAdapter(),
    fileSystem?: DiscoveryFileSystem,
) {
    this.adapter = adapter;

    this.fileSystem = fileSystem ?? {
        hasWorkspace: () =>
            Boolean(vscode.workspace.workspaceFolders?.length),

        findFiles: async () => {
            const excludePattern =
                `**/{${this.ignoredDirectories.join(",")}}/**`;

            const files = await vscode.workspace.findFiles(
                "**/*.{json,yaml,yml}",
                excludePattern,
                2000,
            );

            return files.map((uri) => ({
                uri,
                relativePath: this.getWorkspaceRelativePath(uri),
            }));
        },

        readFile: (uri) => vscode.workspace.fs.readFile(uri),
    };
}

    /**
     * Discover OpenAPI specifications across the current workspace.
     */
    public async discoverWorkspace(): Promise<ApiDiscoveryResult> {
        if (!this.fileSystem.hasWorkspace()) {
            return this.createEmptyResult([
                "No workspace is open. Open a folder before scanning for APIs.",
            ]);
        }

        let files: DiscoveryFile[];

        try {
            files = await this.fileSystem.findFiles();
        } catch (error: unknown) {
            return this.createEmptyResult([
                `Workspace discovery failed: ${this.getErrorMessage(error)}`,
            ]);
        }

        const results: ApiDiscoveryResult[] = [];
        const sourceFiles: string[] = [];
        const warnings: string[] = [];

        for (const file of files) {
            try {
                const content = Buffer.from(
                    await this.fileSystem.readFile(file.uri),
                ).toString("utf8");

                if (!this.isOpenApiDocument(content, file.relativePath)) {
                    continue;
                }

                const result = this.adapter.parse(
                    content,
                    file.relativePath,
                );

                results.push(result);
                sourceFiles.push(file.relativePath);
                warnings.push(...result.warnings);
            } catch (error: unknown) {
                warnings.push(
                    `Could not read ${file.relativePath}: ${this.getErrorMessage(error)}`,
                );
            }
        }

        if (files.length >= 2000) {
            warnings.push(
                "The workspace scan reached its 2,000-file limit. " +
                "Some specifications may not have been scanned.",
            );
        }

        if (sourceFiles.length === 0) {
            warnings.push(
                "No supported OpenAPI specifications were found in the workspace.",
            );
        }

        return this.combineResults(results, sourceFiles, warnings);
    }

    /**
     * Discover endpoints from a manually selected specification.
     */
    public async discoverFile(
        file: vscode.Uri,
    ): Promise<ApiDiscoveryResult> {
        const extension = path.extname(file.fsPath).toLowerCase();

        if (![".json", ".yaml", ".yml"].includes(extension)) {
            return this.createEmptyResult([
                `Unsupported specification file type: ${extension || "(none)"}.`,
            ]);
        }

        try {
            const content = Buffer.from(
                await this.fileSystem.readFile(file),
            ).toString("utf8");

            if (!this.isOpenApiDocument(content, file.fsPath)) {
    return this.createEmptyResult([
        `${file.fsPath} does not contain a supported OpenAPI document.`,
    ]);
}

if (this.isSwagger2Document(content, file.fsPath)) {
    return this.createEmptyResult([
        `Swagger 2.0 is not supported in ${file.fsPath}. This adapter currently supports OpenAPI 3.x.`,
    ]);
}


            const relativePath = this.getWorkspaceRelativePath(file);

            const result = this.adapter.parse(
                content,
                relativePath,
            );

            return this.combineResults(
                [result],
                [relativePath],
                result.warnings,
            );
        } catch (error: unknown) {
            return this.createEmptyResult([
                `Could not read ${file.fsPath}: ${this.getErrorMessage(error)}`,
            ]);
        }
    }

    private isSwagger2Document(
    content: string,
    filePath: string,
): boolean {
    try {
        const document: unknown =
            path.extname(filePath).toLowerCase() === ".json"
                ? JSON.parse(content)
                : parseYaml(content);

        if (
            typeof document !== "object" ||
            document === null ||
            Array.isArray(document)
        ) {
            return false;
        }

        const record = document as Record<string, unknown>;

        return (
            typeof record.swagger === "string" &&
            record.swagger.startsWith("2.")
        );
    } catch {
        return false;
    }
}

    /**
     * Check whether a candidate file contains an OpenAPI or Swagger document.
     *
     * Swagger 2.0 is recognized so the adapter can explain that its
     * version is unsupported instead of silently ignoring it.
     */
    private isOpenApiDocument(
        content: string,
        filePath: string,
    ): boolean {
        try {
            const document: unknown =
                path.extname(filePath).toLowerCase() === ".json"
                    ? JSON.parse(content)
                    : parseYaml(content);

            if (
                typeof document !== "object" ||
                document === null ||
                Array.isArray(document)
            ) {
                return false;
            }

            const record = document as Record<string, unknown>;

            return (
                typeof record.openapi === "string" ||
                (
                    typeof record.swagger === "string" &&
                    record.swagger.startsWith("2.")
                )
            );
        } catch {
            // Ignore malformed files that are unrelated to API discovery.
            return false;
        }
    }

    /**
     * Combine results while removing duplicate endpoint entries from
     * the same source specification.
     */
    private combineResults(
        results: ApiDiscoveryResult[],
        sourceFiles: string[],
        warnings: string[],
    ): ApiDiscoveryResult {
        const endpoints = new Map<string, ApiEndpoint>();

        for (const result of results) {
            for (const endpoint of result.endpoints) {
                const key = [
                    endpoint.source?.filePath ?? "",
                    endpoint.method,
                    endpoint.path,
                    endpoint.operationId ?? "",
                ].join("::");

                if (!endpoints.has(key)) {
                    endpoints.set(key, endpoint);
                }
            }
        }

        return {
            endpoints: [...endpoints.values()],
            sourceFiles: [...new Set(sourceFiles)],
            warnings: [...new Set(warnings)],
            discoveredAt: Date.now(),
        };
    }

    /**
     * Convert an absolute URI into a workspace-relative path.
     */
    private getWorkspaceRelativePath(file: vscode.Uri): string {
        const workspaceFolder =
            vscode.workspace.getWorkspaceFolder(file);

        if (!workspaceFolder) {
            return file.fsPath;
        }

        return path.relative(
            workspaceFolder.uri.fsPath,
            file.fsPath,
        ).split(path.sep).join("/");
    }

    private createEmptyResult(
        warnings: string[] = [],
    ): ApiDiscoveryResult {
        return {
            endpoints: [],
            sourceFiles: [],
            warnings,
            discoveredAt: Date.now(),
        };
    }

    private getErrorMessage(error: unknown): string {
        return error instanceof Error
            ? error.message
            : String(error);
    }
}