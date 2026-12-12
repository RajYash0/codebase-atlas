import * as assert from "node:assert/strict";
import { OpenApiAdapter } from "../api-explorer/discovery/openApiAdapter";

suite("OpenApiAdapter", () => {
const adapter = new OpenApiAdapter();


test("discovers multiple HTTP methods and parameters", () => {
    const specification = [
        "openapi: 3.0.3",
        "info:",
        "  title: Task Manager API",
        "  version: 1.0.0",
        "paths:",
        "  /api/tasks/{id}:",
        "    parameters:",
        "      - name: id",
        "        in: path",
        "        required: true",
        "        schema:",
        "          type: integer",
        "    get:",
        "      operationId: getTask",
        "      summary: Get a task",
        "      parameters:",
        "        - name: includeDetails",
        "          in: query",
        "          required: false",
        "          schema:",
        "            type: boolean",
        "      responses:",
        '        "200":',
        "          description: Task found",
        "          content:",
        "            application/json:",
        "              schema:",
        '                $ref: "#/components/schemas/Task"',
        "    delete:",
        "      operationId: deleteTask",
        "      responses:",
        '        "204":',
        "          description: Task deleted",
        "components:",
        "  schemas:",
        "    Task:",
        "      type: object",
        "      properties:",
        "        id:",
        "          type: integer",
        "        title:",
        "          type: string",
    ].join("\n");

    const result = adapter.parse(specification, "openapi.yaml");

    assert.deepEqual(result.warnings, []);
    assert.equal(result.endpoints.length, 2);

    const getEndpoint = result.endpoints.find(
        (endpoint) => endpoint.method === "GET",
    );

    assert.ok(getEndpoint);
    assert.equal(getEndpoint.path, "/api/tasks/{id}");
    assert.equal(getEndpoint.operationId, "getTask");
    assert.equal(getEndpoint.parameters.length, 2);
    assert.equal(getEndpoint.parameters[0].name, "id");
    assert.equal(getEndpoint.parameters[0].required, true);
    assert.equal(getEndpoint.responses[0].statusCode, 200);

    const deleteEndpoint = result.endpoints.find(
        (endpoint) => endpoint.method === "DELETE",
    );

    assert.ok(deleteEndpoint);
    assert.equal(deleteEndpoint.responses[0].statusCode, 204);
});

test("reports malformed specifications without throwing", () => {
    const result = adapter.parse(
        "{ invalid json",
        "openapi.json",
    );

    assert.equal(result.endpoints.length, 0);
    assert.equal(result.warnings.length, 1);
    assert.match(result.warnings[0], /Unable to parse/);
});

test("rejects unsupported specification versions", () => {
    const result = adapter.parse(
        JSON.stringify({
            swagger: "2.0",
            paths: {
                "/tasks": {
                    get: {
                        responses: {
                            "200": {
                                description: "OK",
                            },
                        },
                    },
                },
            },
        }),
        "openapi.json",
    );

    assert.equal(result.endpoints.length, 0);
    assert.match(result.warnings[0], /OpenAPI 3\.x/);
});

test("records the source file and line of each endpoint", () => {
    const specification = [
        "openapi: 3.0.3",
        "info:",
        "  title: T",
        "  version: 1.0.0",
        "paths:",
        "  /tasks:",
        "    get:",
        "      responses:",
        '        "200":',
        "          description: ok",
    ].join("\n");

    const result = adapter.parse(specification, "docs/openapi.yaml");

    assert.equal(result.endpoints[0].source?.filePath, "docs/openapi.yaml");
    assert.equal(result.endpoints[0].source?.line, 6);
});

});
