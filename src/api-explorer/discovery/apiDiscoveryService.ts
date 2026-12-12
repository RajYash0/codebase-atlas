import type * as vscode from "vscode";

import { DiscoveryManager } from "./discoveryManager";
import { SpringDiscovery } from "./springDiscovery";
import { mergeEndpoints } from "./endpointMerger";

import type { ApiDiscoveryResult, ApiEndpoint } from "../types";

/**
 * Runs every discovery adapter and merges their output into one
 * shared model. Adapters stay independent of each other and of the UI.
 *
 * Manually selected specifications are remembered for the session and
 * included in every later scan.
 */
export class ApiDiscoveryService {
    private readonly manualSpecifications = new Map<string, ApiDiscoveryResult>();

    public constructor(
        private readonly openApi: DiscoveryManager = new DiscoveryManager(),
        private readonly spring: SpringDiscovery = new SpringDiscovery(),
    ) {}

    /** Scans the workspace with all adapters. */
    public async discoverWorkspace(
        isCancelled: () => boolean = () => false,
    ): Promise<ApiDiscoveryResult> {
        const [specs, source] = await Promise.all([
            this.safely("OpenAPI", () => this.openApi.discoverWorkspace()),
            this.safely("Spring Boot", () => this.spring.discoverWorkspace(isCancelled)),
        ]);

        return this.combine([specs, source, ...this.manualSpecifications.values()]);
    }

    /**
     * Adds a manually chosen OpenAPI document and returns the combined
     * result of everything discovered so far.
     */
    public async addSpecification(
        file: vscode.Uri,
        current?: ApiDiscoveryResult,
    ): Promise<ApiDiscoveryResult> {
        const result = await this.safely("OpenAPI", () => this.openApi.discoverFile(file));

        if (result.endpoints.length > 0) {
            this.manualSpecifications.set(file.toString(), result);
        }

        return this.combine(current ? [current, result] : [result]);
    }

    private combine(results: ApiDiscoveryResult[]): ApiDiscoveryResult {
        const endpoints: ApiEndpoint[] = results.flatMap(r => r.endpoints);
        const merged = mergeEndpoints(endpoints);

        // "No OpenAPI specs found" is noise when source discovery found APIs.
        const adapterWarnings = results
            .flatMap(r => r.warnings)
            .filter(warning =>
                merged.endpoints.length === 0 ||
                !warning.startsWith("No supported OpenAPI specifications"),
            );

        return {
            endpoints: merged.endpoints,
            sourceFiles: [...new Set(results.flatMap(r => r.sourceFiles))],
            warnings: [...new Set([...adapterWarnings, ...merged.warnings])],
            discoveredAt: Date.now(),
        };
    }

    /** One failing adapter must not take down the others. */
    private async safely(
        label: string,
        run: () => Promise<ApiDiscoveryResult>,
    ): Promise<ApiDiscoveryResult> {
        try {
            return await run();
        } catch (error: unknown) {
            return {
                endpoints: [],
                sourceFiles: [],
                warnings: [
                    `${label} discovery failed: ${
                        error instanceof Error ? error.message : String(error)
                    }`,
                ],
                discoveredAt: Date.now(),
            };
        }
    }
}
