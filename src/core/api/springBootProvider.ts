import { discoverSpringEndpoints } from "../../api-explorer/discovery/springBootAdapter";
import type { ApiDiscoveryResult } from "../../api-explorer/types";
import type { AnalysisContext, ApiDiscoveryProvider } from "../contracts";

const MAX_JAVA_FILES = 5000;
const READ_BATCH_SIZE = 25;

/**
 * Discovers Spring MVC endpoints by statically parsing Java sources.
 * It is a source-level scan, not Java semantic analysis, and never runs code.
 */
export function createSpringBootProvider(): ApiDiscoveryProvider {
    return {
        id: "spring-boot-provider",
        displayName: "Spring Boot controllers",
        capabilities: [
            {
                technology: "spring-boot",
                capability: "api-discovery",
                level: "supported",
                notes: "@RestController/@Controller mappings parsed from Java source; constant paths are flagged as uncertain.",
            },
        ],

        // The controller annotations themselves are the evidence, so Java
        // sources are enough even when no build file declares Spring Boot.
        appliesTo: context => context.files.withExtension(".java").length > 0,

        async discover(context: AnalysisContext): Promise<ApiDiscoveryResult> {
            const files = context.files.withExtension(".java").slice(0, MAX_JAVA_FILES);
            const result: ApiDiscoveryResult = {
                endpoints: [],
                sourceFiles: [],
                warnings: [],
                discoveredAt: Date.now(),
            };

            for (let i = 0; i < files.length; i += READ_BATCH_SIZE) {
                if (context.signal.aborted) {
                    result.warnings.push("Discovery was cancelled before completion.");
                    break;
                }

                const batch = files.slice(i, i + READ_BATCH_SIZE);
                const contents = await Promise.all(batch.map(file => context.files.readText(file)));

                batch.forEach((file, index) => {
                    const content = contents[index];

                    if (content === undefined) {
                        result.warnings.push(`Skipped ${file}: unreadable or larger than 1 MB.`);
                        return;
                    }

                    // Cheap pre-filter so ordinary classes are not parsed.
                    if (!/@(?:Rest)?Controller\b/.test(content)) {
                        return;
                    }

                    const { endpoints, warnings } = discoverSpringEndpoints(content, file);
                    result.warnings.push(...warnings);

                    if (endpoints.length > 0) {
                        result.endpoints.push(...endpoints);
                        result.sourceFiles.push(file);
                    }
                });
            }

            if (files.length >= MAX_JAVA_FILES) {
                result.warnings.push(
                    `The Java scan reached its ${MAX_JAVA_FILES}-file limit. Some controllers may not have been scanned.`,
                );
            }

            return result;
        },
    };
}
