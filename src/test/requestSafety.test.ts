import * as assert from "node:assert/strict";

import {
    REDACTED,
    assessRequest,
    isLoopbackHost,
    isSensitiveHeader,
    redactHeaders,
} from "../api-explorer/requests/requestSafety";

suite("requestSafety", () => {
    test("recognizes credential headers", () => {
        for (const name of ["Authorization", "COOKIE", "Set-Cookie", "X-Api-Key", "X-Auth-Token", "x-session-id", "X-Client-Secret"]) {
            assert.equal(isSensitiveHeader(name), true, name);
        }

        for (const name of ["Content-Type", "Accept", "User-Agent"]) {
            assert.equal(isSensitiveHeader(name), false, name);
        }
    });

    test("redacts sensitive header values only", () => {
        const redacted = redactHeaders([
            ["Authorization", "Bearer abc"],
            ["Content-Type", "application/json"],
            ["set-cookie", "sid=1"],
        ]);

        assert.deepEqual(redacted, [
            ["Authorization", REDACTED],
            ["Content-Type", "application/json"],
            ["set-cookie", REDACTED],
        ]);
    });

    test("identifies loopback hosts", () => {
        for (const host of [
            "localhost",
            "api.localhost",
            "127.0.0.1",
            "127.1.2.3",
            "[::1]",
            "::1",
            "[::ffff:127.0.0.1]",
            "::ffff:127.1.2.3",
            "::ffff:7f00:1",
        ]) {
            assert.equal(isLoopbackHost(host), true, host);
        }

        for (const host of [
            "example.com",
            "192.168.1.5",
            "10.0.0.1",
            "127.999.999.999",
            "localhost.evil.com",
        ]) {
            assert.equal(isLoopbackHost(host), false, host);
        }
    });

    test("does not require confirmation for safe local requests", () => {
        const result = assessRequest("GET", new URL("http://localhost:8080/api"));

        assert.equal(result.requiresConfirmation, false);
        assert.deepEqual(result.reasons, []);
    });

    test("requires confirmation for DELETE even locally", () => {
        const result = assessRequest("DELETE", new URL("http://localhost:8080/api/1"));

        assert.equal(result.requiresConfirmation, true);
        assert.match(result.reasons[0], /DELETE/);
    });

    test("requires confirmation for remote targets", () => {
        const result = assessRequest("GET", new URL("https://api.example.com/x"));

        assert.equal(result.requiresConfirmation, true);
        assert.match(result.reasons.join(" "), /not a local address/);
    });

    test("warns about credentials over unencrypted remote connections", () => {
        const result = assessRequest("GET", new URL("http://api.example.com/x"), ["Authorization"]);

        assert.match(result.reasons.join(" "), /Credential headers/);
    });
});
