import * as assert from "node:assert/strict";

import { mergeEndpoints, routeKey } from "../api-explorer/discovery/endpointMerger";
import type { ApiEndpoint } from "../api-explorer/types";

function endpoint(overrides: Partial<ApiEndpoint>): ApiEndpoint {
    return {
        id: "id",
        method: "GET",
        path: "/tasks",
        framework: "openapi",
        discoverySource: "openapi-spec",
        confidence: "medium",
        parameters: [],
        responses: [],
        tags: [],
        ...overrides,
    };
}

suite("endpointMerger", () => {
    test("treats differently named path variables as the same route", () => {
        assert.equal(
            routeKey(endpoint({ path: "/tasks/{id}" })),
            routeKey(endpoint({ path: "/tasks/{taskId}/" })),
        );
    });

    test("merges an OpenAPI endpoint with matching source code", () => {
        const spec = endpoint({
            id: "spec",
            path: "/tasks/{id}",
            source: { filePath: "openapi.yaml" },
            summary: "Get a task",
        });

        const code = endpoint({
            id: "code",
            path: "/tasks/{taskId}",
            framework: "spring-boot",
            discoverySource: "source-code",
            confidence: "high",
            source: { filePath: "TaskController.java", line: 12, handlerName: "getTask" },
        });

        const { endpoints, warnings } = mergeEndpoints([code, spec]);

        assert.equal(endpoints.length, 1);
        assert.equal(endpoints[0].id, "spec");
        assert.equal(endpoints[0].summary, "Get a task");
        assert.equal(endpoints[0].confidence, "high");
        assert.equal(endpoints[0].corroboratedBy?.length, 1);
        assert.equal(endpoints[0].corroboratedBy?.[0].location.filePath, "TaskController.java");
        assert.deepEqual(warnings, []);
    });

    test("keeps endpoints that only one source describes", () => {
        const { endpoints } = mergeEndpoints([
            endpoint({ id: "a", path: "/a" }),
            endpoint({ id: "b", path: "/b", framework: "spring-boot", discoverySource: "source-code" }),
        ]);

        assert.equal(endpoints.length, 2);
        assert.equal(endpoints.every(e => e.corroboratedBy === undefined), true);
    });

    test("removes records with the same id", () => {
        const { endpoints } = mergeEndpoints([endpoint({ id: "x" }), endpoint({ id: "x" })]);

        assert.equal(endpoints.length, 1);
    });

    test("keeps and warns about a route defined in several controllers", () => {
        const make = (file: string, id: string): ApiEndpoint => endpoint({
            id,
            framework: "spring-boot",
            discoverySource: "source-code",
            source: { filePath: file, line: 3 },
        });

        const { endpoints, warnings } = mergeEndpoints([make("A.java", "1"), make("B.java", "2")]);

        assert.equal(endpoints.length, 2);
        assert.equal(warnings.length, 1);
        assert.match(warnings[0], /A\.java:3, B\.java:3/);
    });

    test("does not mutate its input", () => {
        const spec = endpoint({ id: "spec", source: { filePath: "o.yaml" } });
        const code = endpoint({
            id: "code",
            framework: "spring-boot",
            discoverySource: "source-code",
            source: { filePath: "C.java" },
        });

        mergeEndpoints([spec, code]);

        assert.equal(spec.corroboratedBy, undefined);
        assert.equal(spec.confidence, "medium");
    });
});
