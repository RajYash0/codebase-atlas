import type * as vscode from "vscode";

import { combineApiResults } from "../../core/api/combine";
import type { AnalysisEngine } from "../../core/engine";
import type { WorkspaceFileSystem } from "../../core/fileIndex";
import { getEngine } from "../../integration/analysis";
import { createVsCodeFileSystem } from "../../integration/vscodeFileSystem";
import { DiscoveryManager } from "./discoveryManager";

import type { ApiDiscoveryResult } from "../types";

/**
 * Runs API discovery through the universal engine and merges the result with
 * any manually selected specifications.
 *
 * Providers (OpenAPI, Spring Boot, and any added later) live in the core as
 * ApiDiscoveryProvider adapters; this class only bridges them to VS Code and
 * remembers manual selections for the session.
 */
export class ApiDiscoveryService {
    private readonly manualSpecifications = new Map<string, ApiDiscoveryResult>();

    public constructor(
        private readonly engine: AnalysisEngine = getEngine(),
        private readonly createFileSystem: () => WorkspaceFileSystem | undefined = createVsCodeFileSystem,
        private readonly openApi: DiscoveryManager = new DiscoveryManager(),
    ) {}

    /** Scans the workspace with every registered API provider. */
    public async discoverWorkspace(signal?: AbortSignal): Promise<ApiDiscoveryResult> {
        const fileSystem = this.createFileSystem();

        if (!fileSystem) {
            return this.combine([
                {
                    endpoints: [],
                    sourceFiles: [],
                    warnings: ["No workspace is open. Open a folder before scanning for APIs."],
                    discoveredAt: Date.now(),
                },
                ...this.manualSpecifications.values(),
            ]);
        }

        const analysis = await this.engine.analyze({
            fileSystem,
            signal,
            include: { dependencies: false, imports: false, api: true },
        });

        // Adapter failures are shown in the explorer's warning list.
        const failures: ApiDiscoveryResult = {
            endpoints: [],
            sourceFiles: [],
            warnings: analysis.warnings
                .filter(warning => warning.code === "adapter-failed")
                .map(warning => warning.message),
            discoveredAt: Date.now(),
        };

        return this.combine([analysis.api, failures, ...this.manualSpecifications.values()]);
    }

    /**
     * Adds a manually chosen OpenAPI document and returns the combined
     * result of everything discovered so far.
     */
    public async addSpecification(
        file: vscode.Uri,
        current?: ApiDiscoveryResult,
    ): Promise<ApiDiscoveryResult> {
        let result: ApiDiscoveryResult;

        try {
            result = await this.openApi.discoverFile(file);
        } catch (error: unknown) {
            result = {
                endpoints: [],
                sourceFiles: [],
                warnings: [`OpenAPI discovery failed: ${error instanceof Error ? error.message : String(error)}`],
                discoveredAt: Date.now(),
            };
        }

        if (result.endpoints.length > 0) {
            this.manualSpecifications.set(file.toString(), result);
        }

        return this.combine(current ? [current, result] : [result]);
    }

    private combine(results: ApiDiscoveryResult[]): ApiDiscoveryResult {
        return combineApiResults(results);
    }
}
