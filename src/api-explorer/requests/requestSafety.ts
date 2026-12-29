import type { HttpMethod } from "../types";

const SENSITIVE_HEADER_NAMES = new Set([
    "authorization",
    "proxy-authorization",
    "cookie",
    "set-cookie",
    "x-api-key",
    "api-key",
    "x-auth-token",
    "x-csrf-token",
    "x-xsrf-token",
]);

const SENSITIVE_HEADER_PATTERN = /token|secret|password|passwd|credential|session/i;

export const REDACTED = "[redacted]";

/** True for headers that commonly carry credentials. */
export function isSensitiveHeader(name: string): boolean {
    const lower = name.trim().toLowerCase();

    return (
        SENSITIVE_HEADER_NAMES.has(lower) ||
        SENSITIVE_HEADER_PATTERN.test(lower)
    );
}

function isIpv4Loopback(host: string): boolean {
    const parts = host.split(".");

    return (
        parts.length === 4 &&
        parts[0] === "127" &&
        parts.slice(1).every((part) => {
            const octet = Number(part);
            return /^\d{1,3}$/.test(part) && octet <= 255;
        })
    );
}

/** Returns a copy of the headers with credential values replaced. */
export function redactHeaders(
    headers: ReadonlyArray<readonly [string, string]>,
): Array<[string, string]> {
    return headers.map(([name, value]) => [
        name,
        isSensitiveHeader(name) ? REDACTED : value,
    ]);
}

/** True for loopback targets such as localhost and 127.0.0.1. */
export function isLoopbackHost(hostname: string): boolean {
    const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
    const mappedIpv4 = host.startsWith("::ffff:")
        ? host.slice("::ffff:".length)
        : "";
    const mappedHex = mappedIpv4.split(":");
    const mappedIpv4Loopback = (
        mappedHex.length === 2 &&
        mappedHex.every((part) => /^[0-9a-f]{1,4}$/.test(part)) &&
        (Number.parseInt(mappedHex[0], 16) & 0xff00) === 0x7f00
    );

    return (
        host === "localhost" ||
        host.endsWith(".localhost") ||
        host === "::1" ||
        host === "0.0.0.0" ||
        isIpv4Loopback(host) ||
        isIpv4Loopback(mappedIpv4) ||
        mappedIpv4Loopback
    );
}

export interface SafetyAssessment {
    requiresConfirmation: boolean;
    reasons: string[];
}

/**
 * Decides whether a request needs explicit user confirmation before it is
 * sent. Anything destructive, and anything that is not a loopback target,
 * is treated as potentially production and requires confirmation.
 */
export function assessRequest(
    method: HttpMethod,
    url: URL,
    headerNames: readonly string[] = [],
): SafetyAssessment {
    const reasons: string[] = [];
    const remote = !isLoopbackHost(url.hostname);

    if (method === "DELETE") {
        reasons.push("DELETE requests can permanently remove data.");
    }

    if (remote) {
        reasons.push(
            `${url.host} is not a local address and may be a shared or ` +
            "production system.",
        );

        if (url.protocol === "http:") {
            reasons.push(
                "The connection is not encrypted (http), so anything sent " +
                "can be read on the network.",
            );

            if (headerNames.some(isSensitiveHeader)) {
                reasons.push(
                    "Credential headers would be sent over an unencrypted connection.",
                );
            }
        }

        if (method === "POST" || method === "PUT" || method === "PATCH") {
            reasons.push(`${method} requests can change data on the remote system.`);
        }
    }

    return { requiresConfirmation: reasons.length > 0, reasons };
}
