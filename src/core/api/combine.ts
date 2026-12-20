import { mergeEndpoints } from "../../api-explorer/discovery/endpointMerger";
import type { ApiDiscoveryResult } from "../../api-explorer/types";

/**
 * Merges the output of several API providers (and any manually added
 * specifications) into one result: OpenAPI and source endpoints for the same
 * route are merged with provenance, duplicates are removed, and ambiguous
 * routes produce warnings.
 */
export function combineApiResults(results: readonly ApiDiscoveryResult[]): ApiDiscoveryResult {
    const merged = mergeEndpoints(results.flatMap(result => result.endpoints));

    // "No OpenAPI specs found" is noise when source discovery found APIs.
    const adapterWarnings = results
        .flatMap(result => result.warnings)
        .filter(
            warning =>
                merged.endpoints.length === 0 ||
                !warning.startsWith("No supported OpenAPI specifications"),
        );

    return {
        endpoints: merged.endpoints,
        sourceFiles: [...new Set(results.flatMap(result => result.sourceFiles))],
        warnings: [...new Set([...adapterWarnings, ...merged.warnings])],
        discoveredAt: Date.now(),
    };
}
