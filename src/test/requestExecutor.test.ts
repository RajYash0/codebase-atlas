import * as assert from "node:assert/strict";

import {
    RequestError,
    buildHeaders,
    buildRequestUrl,
    executeRequest,
} from "../api-explorer/requests/requestExecutor";
import type { ApiRequestInput, FetchLike } from "../api-explorer/requests/requestExecutor";

function input(overrides: Partial<ApiRequestInput> = {}): ApiRequestInput {
    return {
        method: "GET",
        baseUrl: "http://localhost:8080",
        pathTemplate: "/api/tasks/{id}",
        pathParams: { id: "42" },
        query: [],
        headers: [],
        ...overrides,
    };
}

async function rejectsWith(promise: Promise<unknown>, kind: string, pattern?: RegExp): Promise<void> {
    await assert.rejects(promise, (error: unknown) => {
        assert.ok(error instanceof RequestError, String(error));
        assert.equal(error.kind, kind);

        if (pattern) {
            assert.match(error.message, pattern);
        }

        return true;
    });
}

const okFetch: FetchLike = async () =>
    new Response('{"ok":true}', {
        status: 200,
        statusText: "OK",
        headers: { "Content-Type": "application/json", "Set-Cookie": "sid=secret" },
    });

suite("requestExecutor", () => {
    test("builds URLs with encoded path parameters, base path and query", () => {
        const url = buildRequestUrl(input({
            baseUrl: "http://localhost:8080/app/",
            pathParams: { id: "a b/c" },
            query: [{ name: "q", value: "x y" }, { name: " ", value: "ignored" }],
        }));

        assert.equal(url.toString(), "http://localhost:8080/app/api/tasks/a%20b%2Fc?q=x+y");
    });

    test("rejects invalid input before any network use", () => {
        assert.throws(() => buildRequestUrl(input({ baseUrl: "not a url" })), /not valid/);
        assert.throws(() => buildRequestUrl(input({ baseUrl: "ftp://host" })), /http and https/);
        assert.throws(() => buildRequestUrl(input({ baseUrl: "http://user:pw@host" })), /credentials/);
        assert.throws(() => buildRequestUrl(input({ pathParams: {} })), /path parameter\(s\): id/);
        assert.throws(() => buildHeaders([{ name: "Bad Name", value: "x" }]), /not a valid header name/);
        assert.throws(() => buildHeaders([{ name: "X-A", value: "a\r\nX-B: b" }]), /line breaks/);
    });

    test("rejects a body on GET", async () => {
        await rejectsWith(
            executeRequest(input({ body: "{}" }), { timeoutMs: 5000, fetchImpl: okFetch }),
            "validation",
            /cannot have a body/,
        );
    });

    test("rejects out-of-range timeouts", async () => {
        await rejectsWith(executeRequest(input(), { timeoutMs: 10, fetchImpl: okFetch }), "validation", /timeout/);
    });

    test("returns status, timing and body, and redacts credential response headers", async () => {
        const result = await executeRequest(input(), { timeoutMs: 5000, fetchImpl: okFetch });

        assert.equal(result.status, 200);
        assert.equal(result.body, '{"ok":true}');
        assert.equal(result.bodyTruncated, false);
        assert.ok(result.durationMs >= 0);
        assert.deepEqual(result.headers.find(([name]) => name === "set-cookie"), ["set-cookie", "[redacted]"]);
        assert.deepEqual(result.headers.find(([name]) => name === "content-type"), ["content-type", "application/json"]);
    });

    test("never follows redirects and sends the validated request", async () => {
        let captured: Parameters<FetchLike> | undefined;

        await executeRequest(
            input({ method: "POST", body: "{}", headers: [{ name: "Authorization", value: "Bearer t" }] }),
            {
                timeoutMs: 5000,
                fetchImpl: async (...args) => { captured = args; return new Response(null, { status: 302 }); },
            },
        );

        assert.equal(captured?.[1].redirect, "manual");
        assert.equal(captured?.[1].method, "POST");
        assert.equal(captured?.[1].body, "{}");
        assert.equal(captured?.[1].headers.Authorization, "Bearer t");
    });

    test("truncates large response bodies", async () => {
        const big: FetchLike = async () => new Response("x".repeat(5000));
        const result = await executeRequest(input(), { timeoutMs: 5000, fetchImpl: big, maxBodyBytes: 1000 });

        assert.equal(result.body.length, 1000);
        assert.equal(result.bodyTruncated, true);
    });

    test("reports connection failures without leaking request details", async () => {
        const refused: FetchLike = async () => {
            throw Object.assign(new TypeError("fetch failed http://localhost:8080/x?token=SECRET"), {
                cause: { code: "ECONNREFUSED" },
            });
        };

        await assert.rejects(
            executeRequest(input({ query: [{ name: "token", value: "SECRET" }] }), { timeoutMs: 5000, fetchImpl: refused }),
            (error: unknown) => {
                assert.ok(error instanceof RequestError);
                assert.equal(error.kind, "network");
                assert.match(error.message, /Connection refused/);
                assert.doesNotMatch(error.message, /SECRET|localhost/);
                return true;
            },
        );
    });

    test("times out slow requests", async () => {
        const hangs: FetchLike = (_url, init) => new Promise((_resolve, reject) => {
            init.signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
        });

        await rejectsWith(executeRequest(input(), { timeoutMs: 1000, fetchImpl: hangs }), "timeout", /1 seconds/);
    });

    test("can be cancelled while in flight", async () => {
        const hangs: FetchLike = (_url, init) => new Promise((_resolve, reject) => {
            init.signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
        });

        const controller = new AbortController();
        const pending = executeRequest(input(), { timeoutMs: 30000, signal: controller.signal, fetchImpl: hangs });

        setTimeout(() => controller.abort(), 10);

        await rejectsWith(pending, "cancelled");
    });

    test("does not start when already cancelled", async () => {
        const controller = new AbortController();
        controller.abort();

        let called = false;

        await rejectsWith(
            executeRequest(input(), { timeoutMs: 5000, signal: controller.signal, fetchImpl: async () => { called = true; return new Response(); } }),
            "cancelled",
        );

        assert.equal(called, false);
    });
});
