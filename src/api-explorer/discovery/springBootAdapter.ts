import { parseSpringBootSource } from "./springBootParser";
import type {
    ParsedSpringController,
    ParsedSpringHandler,
} from "./springBootParser";

import type {
    ApiEndpoint,
    ApiParameter,
    ConfidenceLevel,
    HttpMethod,
} from "../types";

export interface SpringAdapterResult {
    endpoints: ApiEndpoint[];
    warnings: string[];
}

const HTTP_METHODS = new Set<string>([
    "GET",
    "POST",
    "PUT",
    "PATCH",
    "DELETE",
    "HEAD",
    "OPTIONS",
]);

const CONFIDENCE_RANK: Record<ConfidenceLevel, number> = {
    low: 0,
    medium: 1,
    high: 2,
};

function lowerConfidence(
    current: ConfidenceLevel,
    candidate: ConfidenceLevel,
): ConfidenceLevel {
    return CONFIDENCE_RANK[candidate] < CONFIDENCE_RANK[current]
        ? candidate
        : current;
}

/**
 * Joins a controller base path and a handler path into one route template.
 * Always returns a path with a single leading slash and no trailing slash
 * (except for the root path).
 */
export function joinRoutePaths(base: string, handler: string): string {
    const segments = `${base}/${handler}`
        .split("/")
        .filter(segment => segment.length > 0);

    return `/${segments.join("/")}`;
}

/**
 * Normalizes Spring path variables: "{id:\d{3}}" becomes "{id}".
 * Brace nesting inside regular expressions is respected.
 */
export function normalizePathTemplate(route: string): string {
    let result = "";

    for (let i = 0; i < route.length; i++) {
        if (route[i] !== "{") {
            result += route[i];
            continue;
        }

        let depth = 0;
        let end = -1;

        for (let j = i; j < route.length; j++) {
            if (route[j] === "{") {
                depth++;
            } else if (route[j] === "}") {
                depth--;

                if (depth === 0) {
                    end = j;
                    break;
                }
            }
        }

        if (end === -1) {
            // Unbalanced template: keep the remainder unchanged.
            result += route.slice(i);
            break;
        }

        const inner = route.slice(i + 1, end);
        const colon = inner.indexOf(":");
        const name = (colon === -1 ? inner : inner.slice(0, colon)).trim();

        result += `{${name}}`;
        i = end;
    }

    return result;
}

function extractPathParameters(route: string): ApiParameter[] {
    const names = new Set<string>();

    for (const match of route.matchAll(/\{([^{}]+)\}/g)) {
        names.add(match[1]);
    }

    return [...names].map(name => ({
        name,
        location: "path" as const,
        required: true,
        schema: { type: "string" },
    }));
}

function adaptHandler(
    controller: ParsedSpringController,
    handler: ParsedSpringHandler,
    filePath: string,
): ApiEndpoint[] {
    const notes: string[] = [];
    let confidence: ConfidenceLevel = "high";

    const isRestLike =
        controller.kind === "rest" ||
        controller.responseBody ||
        handler.responseBody;

    if (!isRestLike) {
        confidence = lowerConfidence(confidence, "low");
        notes.push(
            "Declared on a plain @Controller without @ResponseBody; " +
            "this handler may render a view rather than return API data.",
        );
    }

    if (controller.basePathsUnresolved || handler.pathsUnresolved) {
        confidence = lowerConfidence(confidence, "low");
        notes.push(
            "A mapping path uses a constant or expression that static " +
            "parsing cannot resolve; the path shown may be incomplete.",
        );
    }

    let methods: string[] = handler.methods.filter(method =>
        HTTP_METHODS.has(method),
    );

    if (methods.length === 0) {
        confidence = lowerConfidence(confidence, "low");
        notes.push(
            "No HTTP method is declared, so Spring accepts every method. " +
            "Shown as GET; other methods are also valid.",
        );
        methods = ["GET"];
    }

    const endpoints = new Map<string, ApiEndpoint>();

    for (const basePath of controller.basePaths) {
        for (const handlerPath of handler.paths) {
            const route = normalizePathTemplate(
                joinRoutePaths(basePath, handlerPath),
            );

            for (const method of methods as HttpMethod[]) {
                const id =
                    `spring-boot:${method}:${route}:${filePath}:${handler.line}`;

                endpoints.set(id, {
                    id,
                    method,
                    path: route,
                    framework: "spring-boot",
                    discoverySource: "source-code",
                    confidence,
                    source: {
                        filePath,
                        line: handler.line,
                        handlerName: handler.handlerName,
                    },
                    parameters: extractPathParameters(route),
                    responses: [],
                    tags: [controller.className],
                    ...(notes.length > 0 ? { notes: [...notes] } : {}),
                });
            }
        }
    }

    return [...endpoints.values()];
}

/**
 * Converts parsed Spring controllers into shared endpoint records.
 * Controller and handler paths are combined (every combination when
 * several are declared) and every HTTP method becomes its own endpoint.
 */
export function adaptSpringControllers(
    controllers: ParsedSpringController[],
    filePath: string,
): SpringAdapterResult {
    const endpoints: ApiEndpoint[] = [];
    const warnings: string[] = [];

    for (const controller of controllers) {
        if (controller.basePathsUnresolved) {
            warnings.push(
                `${filePath}: class-level path of ${controller.className} ` +
                "could not be fully resolved statically.",
            );
        }

        for (const handler of controller.handlers) {
            if (handler.pathsUnresolved) {
                warnings.push(
                    `${filePath}:${handler.line}: path of ` +
                    `${controller.className}.${handler.handlerName} ` +
                    "could not be fully resolved statically.",
                );
            }

            endpoints.push(...adaptHandler(controller, handler, filePath));
        }
    }

    return { endpoints, warnings };
}

/**
 * Parses one Java source file and returns its Spring endpoints.
 * Never throws: parser failures are reported as warnings.
 */
export function discoverSpringEndpoints(
    source: string,
    filePath: string,
): SpringAdapterResult {
    try {
        return adaptSpringControllers(
            parseSpringBootSource(source),
            filePath,
        );
    } catch (error: unknown) {
        return {
            endpoints: [],
            warnings: [
                `Could not parse ${filePath}: ${
                    error instanceof Error ? error.message : String(error)
                }`,
            ],
        };
    }
}
