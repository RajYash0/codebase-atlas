import * as path from "node:path";
import { parse as parseYaml } from "yaml";

function parseDocument(content: string, filePath: string): Record<string, unknown> | undefined {
    try {
        const document: unknown =
            path.extname(filePath).toLowerCase() === ".json"
                ? JSON.parse(content)
                : parseYaml(content);

        return typeof document === "object" && document !== null && !Array.isArray(document)
            ? (document as Record<string, unknown>)
            : undefined;
    } catch {
        // Malformed files that are unrelated to API discovery are ignored.
        return undefined;
    }
}

/** True for a Swagger 2.x document. */
export function isSwagger2Document(content: string, filePath: string): boolean {
    const record = parseDocument(content, filePath);

    return (
        record !== undefined &&
        typeof record.swagger === "string" &&
        record.swagger.startsWith("2.")
    );
}

/**
 * True for an OpenAPI or Swagger document. Swagger 2.0 is recognized so the
 * adapter can explain that its version is unsupported instead of silently
 * ignoring it.
 */
export function isOpenApiDocument(content: string, filePath: string): boolean {
    const record = parseDocument(content, filePath);

    return (
        record !== undefined &&
        (typeof record.openapi === "string" || isSwagger2Document(content, filePath))
    );
}

/** Cheap text test used before parsing, so large unrelated JSON/YAML is not parsed. */
export function mightBeOpenApi(content: string): boolean {
    return /openapi|swagger/i.test(content);
}
