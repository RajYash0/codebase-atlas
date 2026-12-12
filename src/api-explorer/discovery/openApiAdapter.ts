import * as path from "node:path";
import { parse as parseYaml } from "yaml";

import {
type ApiDiscoveryResult,
type ApiEndpoint,
type ApiFramework,
type ApiParameter,
type ApiRequestBody,
type ApiResponseDefinition,
type HttpMethod,
} from "../types";

type JsonObject = Record<string, unknown>;

const HTTP_METHODS: readonly HttpMethod[] = [
"GET",
"POST",
"PUT",
"PATCH",
"DELETE",
"HEAD",
"OPTIONS",
];

const METHODS = new Set<string>(
HTTP_METHODS.map((method) => method.toLowerCase()),
);

const METHODS_WITHOUT_BODY = new Set<HttpMethod>([
"GET",
"HEAD",
"DELETE",
"OPTIONS",
]);

export class OpenApiAdapter {
/**
* Parse an OpenAPI 3.x document and convert its operations
* into Codebase Atlas' shared endpoint model.
*/
public parse(
content: string,
filePath: string,
): ApiDiscoveryResult {
const endpoints: ApiEndpoint[] = [];
const warnings: string[] = [];
const sourceFiles = [filePath];


    let document: unknown;

    try {
        document = this.parseDocument(content, filePath);
    } catch (error: unknown) {
        return {
            endpoints,
            sourceFiles,
            warnings: [
                `Unable to parse ${filePath}: ${this.errorMessage(error)}`,
            ],
            discoveredAt: Date.now(),
        };
    }

    if (!this.isObject(document)) {
        return this.result(
            endpoints,
            sourceFiles,
            [`Invalid OpenAPI document in ${filePath}: expected an object.`],
        );
    }

    const version = document.openapi;

    if (
        typeof version !== "string" ||
        !/^3\.\d+\.\d+(?:[-+].*)?$/.test(version)
    ) {
        return this.result(
            endpoints,
            sourceFiles,
            [
                `Unsupported specification in ${filePath}. ` +
                "This adapter currently supports OpenAPI 3.x documents.",
            ],
        );
    }

    const paths = document.paths;

    if (!this.isObject(paths)) {
        return this.result(
            endpoints,
            sourceFiles,
            [`OpenAPI document ${filePath} has no valid paths object.`],
        );
    }

    for (const [routePath, pathItemValue] of Object.entries(paths)) {
        if (routePath.startsWith("x-")) {
            continue;
        }

        const pathItem = this.resolveLocalReference(
            pathItemValue,
            document,
            warnings,
            `path ${routePath}`,
        );

        if (!this.isObject(pathItem)) {
            warnings.push(
                `Skipping ${routePath}: its path definition is invalid.`,
            );
            continue;
        }

        const pathParameters = this.readParameters(
            pathItem.parameters,
            document,
            warnings,
            routePath,
        );

        for (const [methodName, operationValue] of Object.entries(pathItem)) {
            const normalizedMethod = methodName.toLowerCase();

            if (!METHODS.has(normalizedMethod)) {
                continue;
            }

            const method = normalizedMethod.toUpperCase() as HttpMethod;

            const operation = this.resolveLocalReference(
                operationValue,
                document,
                warnings,
                `${method} ${routePath}`,
            );

            if (!this.isObject(operation)) {
                warnings.push(
                    `Skipping ${method} ${routePath}: invalid operation.`,
                );
                continue;
            }

            const operationParameters = this.readParameters(
                operation.parameters,
                document,
                warnings,
                `${method} ${routePath}`,
            );

            const parameters = this.mergeParameters(
                pathParameters,
                operationParameters,
            );

            const requestBody = this.readRequestBody(
                operation.requestBody,
                document,
                warnings,
                `${method} ${routePath}`,
            );

            const responses = this.readResponses(
                operation.responses,
                document,
                warnings,
                `${method} ${routePath}`,
            );

            const operationId =
                typeof operation.operationId === "string"
                    ? operation.operationId
                    : undefined;

            const tags = Array.isArray(operation.tags)
                ? operation.tags.filter(
                    (tag): tag is string => typeof tag === "string",
                )
                : [];

            endpoints.push({
                id: this.createEndpointId(
                    filePath,
                    method,
                    routePath,
                    operationId,
                ),
                method,
                path: routePath,
                source: {
                    filePath,
                    line: this.findPathLine(content, routePath),
                },
                framework: "openapi" satisfies ApiFramework,
                discoverySource: "openapi-spec",
                confidence: "high",
                summary: this.optionalString(operation.summary),
                description: this.optionalString(operation.description),
                operationId,
                parameters,
                requestBody,
                responses,
                tags,
            });
        }
    }

    return this.result(endpoints, sourceFiles, warnings);
}

private parseDocument(content: string, filePath: string): unknown {
    if (path.extname(filePath).toLowerCase() === ".json") {
        return JSON.parse(content) as unknown;
    }

    return parseYaml(content);
}

private readParameters(
    value: unknown,
    document: JsonObject,
    warnings: string[],
    context: string,
): ApiParameter[] {
    if (value === undefined) {
        return [];
    }

    if (!Array.isArray(value)) {
        warnings.push(`Invalid parameters in ${context}.`);
        return [];
    }

    const parameters: ApiParameter[] = [];

    for (const parameterValue of value) {
        const parameter = this.resolveLocalReference(
            parameterValue,
            document,
            warnings,
            `parameter in ${context}`,
        );

        if (!this.isObject(parameter)) {
            continue;
        }

        const name = parameter.name;
        const location = parameter.in;

        if (
            typeof name !== "string" ||
            !["path", "query", "header", "cookie"].includes(
                String(location),
            )
        ) {
            warnings.push(`Skipping an invalid parameter in ${context}.`);
            continue;
        }

        const schema = this.resolveSchema(
            parameter.schema,
            document,
            warnings,
            `parameter ${name}`,
        );

        parameters.push({
            name,
            location: location as ApiParameter["location"],
            required:
                location === "path" || parameter.required === true,
            description: this.optionalString(parameter.description),
            schema,
        });
    }

    return parameters;
}

private readRequestBody(
    value: unknown,
    document: JsonObject,
    warnings: string[],
    context: string,
): ApiRequestBody | undefined {
    if (value === undefined) {
        return undefined;
    }

    const body = this.resolveLocalReference(
        value,
        document,
        warnings,
        `request body for ${context}`,
    );

    if (!this.isObject(body)) {
        warnings.push(`Invalid request body for ${context}.`);
        return undefined;
    }

    const content = this.isObject(body.content) ? body.content : {};
    const contentType = Object.keys(content)[0];
    const mediaType = contentType ? content[contentType] : undefined;

    const schema =
        this.isObject(mediaType)
            ? this.resolveSchema(
                mediaType.schema,
                document,
                warnings,
                `request body for ${context}`,
            )
            : undefined;

    return {
        required: body.required === true,
        contentType,
        schema,
    };
}

private readResponses(
    value: unknown,
    document: JsonObject,
    warnings: string[],
    context: string,
): ApiResponseDefinition[] {
    if (!this.isObject(value)) {
        warnings.push(`No valid response definitions for ${context}.`);
        return [];
    }

    const responses: ApiResponseDefinition[] = [];

    for (const [status, responseValue] of Object.entries(value)) {
        const response = this.resolveLocalReference(
            responseValue,
            document,
            warnings,
            `response ${status} for ${context}`,
        );

        if (!this.isObject(response)) {
            continue;
        }

        const content = this.isObject(response.content)
            ? response.content
            : {};

        const contentType = Object.keys(content)[0];
        const mediaType = contentType ? content[contentType] : undefined;

        const schema =
            this.isObject(mediaType)
                ? this.resolveSchema(
                    mediaType.schema,
                    document,
                    warnings,
                    `response ${status} for ${context}`,
                )
                : undefined;

        const numericStatus = Number(status);
        const statusCode =
            status === "default"
                ? "default"
                : Number.isInteger(numericStatus) &&
                    numericStatus >= 100 &&
                    numericStatus <= 599
                    ? numericStatus
                    : undefined;

        if (statusCode === undefined) {
            warnings.push(
                `Ignoring invalid response status "${status}" for ${context}.`,
            );
            continue;
        }

        responses.push({
            statusCode,
            description: this.optionalString(response.description),
            contentType,
            schema,
        });
    }

    return responses;
}

/**
 * Resolves local JSON Pointers such as #/components/schemas/Task.
 * Returns the referenced value, not a fully dereferenced schema.
 */
private resolveLocalReference(
    value: unknown,
    document: JsonObject,
    warnings: string[],
    context: string,
    visited: Set<string> = new Set(),
): unknown {
    if (!this.isObject(value) || typeof value.$ref !== "string") {
        return value;
    }

    const reference = value.$ref;

    if (!reference.startsWith("#/")) {
        warnings.push(
            `External reference "${reference}" in ${context} is not resolved.`,
        );
        return undefined;
    }

    if (visited.has(reference)) {
        warnings.push(
            `Circular reference "${reference}" encountered in ${context}.`,
        );
        return undefined;
    }

    const target = this.getJsonPointer(document, reference);

    if (target === undefined) {
        warnings.push(
            `Unable to resolve reference "${reference}" in ${context}.`,
        );
        return undefined;
    }

    const nextVisited = new Set(visited);
    nextVisited.add(reference);

    return this.resolveLocalReference(
        target,
        document,
        warnings,
        context,
        nextVisited,
    );
}

private resolveSchema(
    value: unknown,
    document: JsonObject,
    warnings: string[],
    context: string,
): JsonObject | undefined {
    if (!this.isObject(value)) {
        return undefined;
    }

    const resolved = this.resolveLocalReference(
        value,
        document,
        warnings,
        `schema for ${context}`,
    );

    return this.isObject(resolved) ? resolved : undefined;
}

private getJsonPointer(
    document: JsonObject,
    reference: string,
): unknown {
    const segments = reference
        .slice(2)
        .split("/")
        .map((segment) =>
            segment.replace(/~1/g, "/").replace(/~0/g, "~"),
        );

    let current: unknown = document;

    for (const segment of segments) {
        if (!this.isObject(current) && !Array.isArray(current)) {
            return undefined;
        }

        if (!(segment in current)) {
            return undefined;
        }

        current = current[segment as keyof typeof current];
    }

    return current;
}

private mergeParameters(
    pathParameters: ApiParameter[],
    operationParameters: ApiParameter[],
): ApiParameter[] {
    const merged = new Map<string, ApiParameter>();

    for (const parameter of pathParameters) {
        merged.set(`${parameter.location}:${parameter.name}`, parameter);
    }

    // OpenAPI operation-level parameters override path-level parameters
    // with the same name and location.
    for (const parameter of operationParameters) {
        merged.set(`${parameter.location}:${parameter.name}`, parameter);
    }

    return [...merged.values()];
}

private createEndpointId(
    filePath: string,
    method: HttpMethod,
    routePath: string,
    operationId?: string,
): string {
    const identity = operationId ?? `${method}-${routePath}`;

    return `${filePath}:${identity}`
        .replace(/\\/g, "/")
        .replace(/[^a-zA-Z0-9_./:-]/g, "_");
}

/**
 * Best-effort one-based line of a route key in the raw document, so the
 * editor can open the specification near the operation. Returns undefined
 * when the key cannot be located reliably.
 */
private findPathLine(content: string, routePath: string): number | undefined {
    const lines = content.split(/\r?\n/);

    for (let i = 0; i < lines.length; i++) {
        const trimmed = lines[i].trim();

        if (
            trimmed.startsWith(`${routePath}:`) ||
            trimmed.startsWith(`"${routePath}":`) ||
            trimmed.startsWith(`'${routePath}':`)
        ) {
            return i + 1;
        }
    }

    return undefined;
}

private optionalString(value: unknown): string | undefined {
    return typeof value === "string" ? value : undefined;
}

private isObject(value: unknown): value is JsonObject {
    return (
        typeof value === "object" &&
        value !== null &&
        !Array.isArray(value)
    );
}

private errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

private result(
    endpoints: ApiEndpoint[],
    sourceFiles: string[],
    warnings: string[],
): ApiDiscoveryResult {
    return {
        endpoints,
        sourceFiles,
        warnings,
        discoveredAt: Date.now(),
    };
}


}
