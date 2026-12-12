import { redactHeaders } from "./requestSafety";
import type { HttpMethod } from "../types";

export interface NameValue {
    name: string;
    value: string;
}

export interface ApiRequestInput {
    method: HttpMethod;
    /** Origin plus optional base path, e.g. http://localhost:8080/app. */
    baseUrl: string;
    /** Route template, e.g. /api/tasks/{id}. */
    pathTemplate: string;
    pathParams: Record<string, string>;
    query: NameValue[];
    headers: NameValue[];
    body?: string;
}

export interface ApiResponseResult {
    status: number;
    statusText: string;
    /** Headers with credential values already redacted. */
    headers: Array<[string, string]>;
    body: string;
    bodyTruncated: boolean;
    sizeBytes: number;
    durationMs: number;
}

export type RequestErrorKind =
    | "validation"
    | "network"
    | "timeout"
    | "cancelled";

export class RequestError extends Error {
    public constructor(
        public readonly kind: RequestErrorKind,
        message: string,
    ) {
        super(message);
        this.name = "RequestError";
    }
}

export type FetchLike = (
    input: string,
    init: {
        method: string;
        headers: Record<string, string>;
        body?: string;
        signal: AbortSignal;
        redirect: "manual";
    },
) => Promise<Response>;

export interface ExecuteOptions {
    timeoutMs: number;
    signal?: AbortSignal;
    fetchImpl?: FetchLike;
    maxBodyBytes?: number;
}

export const DEFAULT_TIMEOUT_MS = 30_000;
export const MIN_TIMEOUT_MS = 1_000;
export const MAX_TIMEOUT_MS = 300_000;
export const MAX_BODY_BYTES = 1024 * 1024;

const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
const BODYLESS_METHODS = new Set<HttpMethod>(["GET", "HEAD"]);

/**
 * Validates the input and builds the final URL.
 * Throws RequestError("validation") with a user-readable message.
 */
export function buildRequestUrl(input: ApiRequestInput): URL {
    let base: URL;

    try {
        base = new URL(input.baseUrl.trim());
    } catch {
        throw new RequestError(
            "validation",
            "The base URL is not valid. Use a full address such as http://localhost:8080.",
        );
    }

    if (base.protocol !== "http:" && base.protocol !== "https:") {
        throw new RequestError("validation", "Only http and https URLs are supported.");
    }

    if (base.username || base.password) {
        throw new RequestError(
            "validation",
            "Do not put credentials in the URL. Use a header instead.",
        );
    }

    const missing: string[] = [];

    const route = input.pathTemplate.replace(/\{([^{}]+)\}/g, (_match, name: string) => {
        const value = input.pathParams[name];

        if (value === undefined || value.trim() === "") {
            missing.push(name);
            return "";
        }

        return encodeURIComponent(value);
    });

    if (missing.length > 0) {
        throw new RequestError(
            "validation",
            `Enter a value for path parameter(s): ${missing.join(", ")}.`,
        );
    }

    const basePath = base.pathname.replace(/\/+$/, "");
    const url = new URL(base.origin);
    url.pathname = `${basePath}${route.startsWith("/") ? route : `/${route}`}`;

    for (const { name, value } of input.query) {
        if (name.trim() !== "") {
            url.searchParams.append(name.trim(), value);
        }
    }

    return url;
}

/** Validates headers and returns them as a plain object. */
export function buildHeaders(headers: NameValue[]): Record<string, string> {
    const result: Record<string, string> = {};

    for (const { name, value } of headers) {
        const trimmed = name.trim();

        if (trimmed === "") {
            continue;
        }

        if (!HEADER_NAME.test(trimmed)) {
            throw new RequestError("validation", `"${trimmed}" is not a valid header name.`);
        }

        if (/[\r\n]/.test(value)) {
            throw new RequestError(
                "validation",
                `The value of header "${trimmed}" must not contain line breaks.`,
            );
        }

        result[trimmed] = value;
    }

    return result;
}

function describeNetworkError(error: unknown): string {
    // Only the error code is reported: messages can echo URLs or headers.
    const cause = (error as { cause?: { code?: unknown } } | undefined)?.cause;
    const code = typeof cause?.code === "string" ? cause.code : undefined;

    switch (code) {
        case "ECONNREFUSED":
            return "Connection refused. Is the server running at that address?";
        case "ENOTFOUND":
            return "The host name could not be found.";
        case "ECONNRESET":
            return "The connection was reset by the server.";
        case "CERT_HAS_EXPIRED":
        case "DEPTH_ZERO_SELF_SIGNED_CERT":
        case "SELF_SIGNED_CERT_IN_CHAIN":
        case "UNABLE_TO_VERIFY_LEAF_SIGNATURE":
            return `The server's TLS certificate was rejected (${code}).`;
        default:
            return code
                ? `The request failed (${code}).`
                : "The request failed before a response was received.";
    }
}

async function readBody(
    response: Response,
    maxBytes: number,
): Promise<{ text: string; truncated: boolean; size: number }> {
    if (!response.body) {
        return { text: "", truncated: false, size: 0 };
    }

    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    let truncated = false;

    for (;;) {
        const { done, value } = await reader.read();

        if (done) {
            break;
        }

        size += value.byteLength;

        if (size > maxBytes) {
            const remaining = maxBytes - (size - value.byteLength);

            if (remaining > 0) {
                chunks.push(value.subarray(0, remaining));
            }

            truncated = true;
            await reader.cancel();
            break;
        }

        chunks.push(value);
    }

    return {
        text: Buffer.concat(chunks).toString("utf8"),
        truncated,
        size,
    };
}

/**
 * Sends one HTTP request. This function never runs on its own: callers
 * must invoke it in response to an explicit user action.
 *
 * - Redirects are not followed, so credentials are never forwarded to a
 *   different host; a 3xx response is returned as-is.
 * - Credential-bearing response headers are redacted in the result.
 * - Errors never include the URL, headers or body.
 */
export async function executeRequest(
    input: ApiRequestInput,
    options: ExecuteOptions,
): Promise<ApiResponseResult> {
    const url = buildRequestUrl(input);
    const headers = buildHeaders(input.headers);
    const hasBody = input.body !== undefined && input.body !== "";

    if (hasBody && BODYLESS_METHODS.has(input.method)) {
        throw new RequestError("validation", `${input.method} requests cannot have a body.`);
    }

    if (
        !Number.isFinite(options.timeoutMs) ||
        options.timeoutMs < MIN_TIMEOUT_MS ||
        options.timeoutMs > MAX_TIMEOUT_MS
    ) {
        throw new RequestError(
            "validation",
            `The timeout must be between ${MIN_TIMEOUT_MS / 1000} and ${MAX_TIMEOUT_MS / 1000} seconds.`,
        );
    }

    if (options.signal?.aborted) {
        throw new RequestError("cancelled", "The request was cancelled.");
    }

    const controller = new AbortController();
    let timedOut = false;

    const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
    }, options.timeoutMs);

    const onExternalAbort = (): void => controller.abort();
    options.signal?.addEventListener("abort", onExternalAbort, { once: true });

    const fetchImpl: FetchLike =
        options.fetchImpl ?? ((resource, init) => fetch(resource, init));

    const started = Date.now();

    try {
        const response = await fetchImpl(url.toString(), {
            method: input.method,
            headers,
            ...(hasBody ? { body: input.body } : {}),
            signal: controller.signal,
            redirect: "manual",
        });

        const body = await readBody(response, options.maxBodyBytes ?? MAX_BODY_BYTES);

        const responseHeaders: Array<[string, string]> = [];
        response.headers.forEach((value, name) => responseHeaders.push([name, value]));

        return {
            status: response.status,
            statusText: response.statusText,
            headers: redactHeaders(responseHeaders),
            body: body.text,
            bodyTruncated: body.truncated,
            sizeBytes: body.size,
            durationMs: Date.now() - started,
        };
    } catch (error: unknown) {
        if (error instanceof RequestError) {
            throw error;
        }

        if (timedOut) {
            throw new RequestError(
                "timeout",
                `The request timed out after ${options.timeoutMs / 1000} seconds.`,
            );
        }

        if (controller.signal.aborted || options.signal?.aborted) {
            throw new RequestError("cancelled", "The request was cancelled.");
        }

        throw new RequestError("network", describeNetworkError(error));
    } finally {
        clearTimeout(timer);
        options.signal?.removeEventListener("abort", onExternalAbort);
    }
}
