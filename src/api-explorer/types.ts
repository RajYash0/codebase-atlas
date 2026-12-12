/**
 * Shared types for the Codebase Atlas API Explorer.
 *
 * Discovery adapters convert framework-specific API definitions
 * into these common representations.
 */

export type HttpMethod =
    | "GET"
    | "POST"
    | "PUT"
    | "PATCH"
    | "DELETE"
    | "HEAD"
    | "OPTIONS";

export type ApiFramework =
    | "openapi"
    | "express"
    | "spring-boot"
    | "fastapi"
    | "nextjs"
    | "unknown";

export type DiscoverySource =
    | "openapi-spec"
    | "source-code"
    | "runtime";

export type ConfidenceLevel = "high" | "medium" | "low";

export interface SourceLocation {
    /** Workspace-relative path to the source file. */
    filePath: string;

    /** One-based line number, when available. */
    line?: number;

    /** Handler or function name, when available. */
    handlerName?: string;
}

/**
 * Another place that independently defines the same route.
 * Used when discovery sources agree (for example an OpenAPI
 * document and the Spring controller that implements it).
 */
export interface CorroboratingSource {
    framework: ApiFramework;
    discoverySource: DiscoverySource;
    location: SourceLocation;
}

export interface ApiParameter {
    name: string;
    location: "path" | "query" | "header" | "cookie";
    required: boolean;
    description?: string;
    schema?: Record<string, unknown>;
}

export interface ApiRequestBody {
    required: boolean;
    contentType?: string;
    schema?: Record<string, unknown>;
}

export interface ApiResponseDefinition {
    statusCode: number | "default";
    description?: string;
    contentType?: string;
    schema?: Record<string, unknown>;
}

export interface ApiEndpoint {
    /** Stable identifier within the current discovery context. */
    id: string;

    method: HttpMethod;

    /** Route template, such as /api/tasks/{id}. */
    path: string;

    /** Framework or specification that defines this endpoint. */
    framework: ApiFramework;

    /** Where Atlas discovered the endpoint. */
    discoverySource: DiscoverySource;

    /** How confidently Atlas identified the endpoint. */
    confidence: ConfidenceLevel;

    source?: SourceLocation;

    /** Other sources that define the same route (set when merging). */
    corroboratedBy?: CorroboratingSource[];

    summary?: string;
    description?: string;
    operationId?: string;

    parameters: ApiParameter[];

    requestBody?: ApiRequestBody;

    responses: ApiResponseDefinition[];

    /** Tags or controller/group names, when available. */
    tags: string[];

    /**
     * Human-readable caveats about how the endpoint was identified,
     * for example why its confidence is below "high".
     */
    notes?: string[];
}

export interface ApiDiscoveryResult {
    endpoints: ApiEndpoint[];

    /** Workspace-relative files used during discovery. */
    sourceFiles: string[];

    warnings: string[];

    discoveredAt: number;
}
