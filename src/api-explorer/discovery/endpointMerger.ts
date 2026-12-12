import type {
    ApiEndpoint,
    ConfidenceLevel,
    CorroboratingSource,
} from "../types";

export interface MergeResult {
    endpoints: ApiEndpoint[];
    warnings: string[];
}

/**
 * Key that identifies a route independent of path-variable names,
 * so "/tasks/{id}" and "/tasks/{taskId}" are recognized as the same route.
 */
export function routeKey(endpoint: ApiEndpoint): string {
    const path = endpoint.path
        .replace(/\{[^{}]*\}/g, "{}")
        .replace(/\/+$/, "") || "/";

    return `${endpoint.method} ${path}`;
}

function rank(confidence: ConfidenceLevel): number {
    return confidence === "high" ? 2 : confidence === "medium" ? 1 : 0;
}

function describe(endpoint: ApiEndpoint): string {
    const where = endpoint.source
        ? `${endpoint.source.filePath}${
            endpoint.source.line ? `:${endpoint.source.line}` : ""
        }`
        : endpoint.framework;

    return where;
}

/**
 * Merges endpoints from several discovery adapters.
 *
 * - An endpoint described by both an OpenAPI document and source code is
 *   kept once. The OpenAPI record is primary (it carries schemas and
 *   documentation); the source location is attached as corroboration and
 *   the confidence is raised to "high", because two independent sources
 *   agree.
 * - Identical records (same id) are removed.
 * - The same route defined in several different places is kept, but a
 *   warning is emitted so ambiguity is visible rather than hidden.
 *
 * Static matching does not prove that the running application exposes the
 * route; it only shows that two static sources agree.
 */
export function mergeEndpoints(endpoints: ApiEndpoint[]): MergeResult {
    const warnings: string[] = [];
    const groups = new Map<string, ApiEndpoint[]>();

    for (const endpoint of endpoints) {
        const key = routeKey(endpoint);
        const group = groups.get(key);

        if (group) {
            group.push(endpoint);
        } else {
            groups.set(key, [endpoint]);
        }
    }

    const merged: ApiEndpoint[] = [];

    for (const [key, group] of groups) {
        // Remove records that are exactly the same discovery.
        const unique = [
            ...new Map(group.map(endpoint => [endpoint.id, endpoint])).values(),
        ];

        const specs = unique.filter(e => e.framework === "openapi");
        const others = unique.filter(e => e.framework !== "openapi");

        if (specs.length > 0 && others.length > 0) {
            const primary: ApiEndpoint = {
                ...specs[0],
                corroboratedBy: [...(specs[0].corroboratedBy ?? [])],
            };

            for (const other of others) {
                if (!other.source) {
                    continue;
                }

                const corroboration: CorroboratingSource = {
                    framework: other.framework,
                    discoverySource: other.discoverySource,
                    location: other.source,
                };

                primary.corroboratedBy?.push(corroboration);
            }

            if (primary.corroboratedBy && primary.corroboratedBy.length > 0) {
                if (rank(primary.confidence) < rank("high")) {
                    primary.confidence = "high";
                }
            } else {
                delete primary.corroboratedBy;
            }

            merged.push(primary, ...specs.slice(1));
        } else {
            merged.push(...unique);
        }

        if (unique.length > 1 && !(specs.length > 0 && others.length > 0)) {
            // Several records for one route without OpenAPI/source agreement.
            warnings.push(
                `Route ${key} is defined in ${unique.length} places: ` +
                `${unique.map(describe).join(", ")}.`,
            );
        } else if (specs.length > 1 || others.length > 1) {
            warnings.push(
                `Route ${key} is defined in more than one place: ` +
                `${unique.map(describe).join(", ")}.`,
            );
        }
    }

    return { endpoints: merged, warnings };
}
