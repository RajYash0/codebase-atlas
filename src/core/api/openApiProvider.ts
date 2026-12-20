import { OpenApiAdapter } from "../../api-explorer/discovery/openApiAdapter";
import {
    isOpenApiDocument,
    mightBeOpenApi,
} from "../../api-explorer/discovery/openApiDetection";
import type { ApiDiscoveryResult } from "../../api-explorer/types";
import type { AnalysisContext, ApiDiscoveryProvider } from "../contracts";

const MAX_SPEC_CANDIDATES = 2000;

/** Discovers endpoints from OpenAPI 3.x JSON/YAML documents. */
export function createOpenApiProvider(adapter = new OpenApiAdapter()): ApiDiscoveryProvider {
    return {
        id: "openapi-provider",
        displayName: "OpenAPI specifications",
        capabilities: [
            {
                technology: "openapi",
                capability: "api-discovery",
                level: "supported",
                notes: "OpenAPI 3.x JSON and YAML. Swagger 2.0 is reported as unsupported.",
            },
            { technology: "openapi", capability: "detection", level: "supported" },
        ],

        // A specification can exist in any workspace, so this always applies.
        appliesTo: () => true,

        async discover(context: AnalysisContext): Promise<ApiDiscoveryResult> {
            const candidates = [
                ...context.files.withExtension(".json"),
                ...context.files.withExtension(".yaml"),
                ...context.files.withExtension(".yml"),
            ].slice(0, MAX_SPEC_CANDIDATES);

            const endpoints: ApiDiscoveryResult["endpoints"] = [];
            const sourceFiles: string[] = [];
            const warnings: string[] = [];

            for (const file of candidates) {
                if (context.signal.aborted) {
                    break;
                }

                const content = await context.files.readText(file);

                if (content === undefined) {
                    continue;
                }

                if (!mightBeOpenApi(content) || !isOpenApiDocument(content, file)) {
                    continue;
                }

                const result = adapter.parse(content, file);

                // Same de-duplication the v0.0.6 manager applied per source.
                const seen = new Set(
                    endpoints.map(e => `${e.source?.filePath}::${e.method}::${e.path}::${e.operationId ?? ""}`),
                );

                for (const endpoint of result.endpoints) {
                    const key = `${endpoint.source?.filePath}::${endpoint.method}::${endpoint.path}::${endpoint.operationId ?? ""}`;

                    if (!seen.has(key)) {
                        seen.add(key);
                        endpoints.push(endpoint);
                    }
                }

                sourceFiles.push(file);
                warnings.push(...result.warnings);
            }

            if (candidates.length >= MAX_SPEC_CANDIDATES) {
                warnings.push(
                    "The workspace scan reached its 2,000-file limit. Some specifications may not have been scanned.",
                );
            }

            if (sourceFiles.length === 0) {
                warnings.push("No supported OpenAPI specifications were found in the workspace.");
            }

            return {
                endpoints,
                sourceFiles: [...new Set(sourceFiles)],
                warnings: [...new Set(warnings)],
                discoveredAt: Date.now(),
            };
        },
    };
}
