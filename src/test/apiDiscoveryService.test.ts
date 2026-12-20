import * as assert from "node:assert/strict";

import { ApiDiscoveryService } from "../api-explorer/discovery/apiDiscoveryService";
import { AnalysisEngine, createDefaultRegistry, createMemoryFileSystem } from "../core";

function spec(paths: string[]): string {
    return [
        "openapi: 3.0.3",
        "info:",
        "  title: T",
        "  version: 1.0.0",
        "paths:",
        ...paths.flatMap(p => [`  ${p}:`, "    get:", "      responses:", '        "200":', "          description: ok"]),
    ].join("\n");
}

const controller = `
@RestController
@RequestMapping("/api")
public class TaskController {
    @GetMapping("/tasks/{taskId}")
    public String one() { return ""; }

    @DeleteMapping("/tasks/{taskId}")
    public void remove() {}
}
`;

function build(files: Record<string, string>, registry = createDefaultRegistry()): ApiDiscoveryService {
    return new ApiDiscoveryService(new AnalysisEngine(registry), () => createMemoryFileSystem(files));
}

suite("ApiDiscoveryService", () => {
    test("combines OpenAPI and Spring discovery and corroborates matching routes", async () => {
        const result = await build({ "openapi.yaml": spec(["/api/tasks/{id}"]), "TaskController.java": controller }).discoverWorkspace();
        const get = result.endpoints.find(e => e.method === "GET");
        const del = result.endpoints.find(e => e.method === "DELETE");

        assert.equal(result.endpoints.length, 2);
        assert.equal(get?.framework, "openapi");
        assert.equal(get?.confidence, "high");
        assert.equal(get?.corroboratedBy?.[0].framework, "spring-boot");
        assert.equal(del?.framework, "spring-boot");
        assert.deepEqual([...result.sourceFiles].sort(), ["TaskController.java", "openapi.yaml"]);
    });

    test("handles multiple specifications in one workspace", async () => {
        const result = await build({ "a.yaml": spec(["/a"]), "b.yaml": spec(["/b"]) }).discoverWorkspace();

        assert.deepEqual(result.endpoints.map(e => e.path).sort(), ["/a", "/b"]);
    });

    test("reports duplicate routes defined in more than one specification", async () => {
        const result = await build({ "a.yaml": spec(["/same"]), "b.yaml": spec(["/same"]) }).discoverWorkspace();

        assert.equal(result.endpoints.length, 2);
        assert.ok(result.warnings.some(w => /GET \/same is defined in/.test(w)), result.warnings.join("|"));
    });

    test("isolates a failing adapter", async () => {
        const registry = createDefaultRegistry().registerApiProvider({
            id: "zz-broken", displayName: "broken", capabilities: [],
            appliesTo: () => true,
            discover: async () => { throw new Error("boom"); },
        });

        const result = await build({ "TaskController.java": controller }, registry).discoverWorkspace();

        assert.equal(result.endpoints.length, 2);
        assert.ok(result.warnings.some(w => /zz-broken failed: boom/.test(w)));
    });

    test("does not crash on a malformed specification", async () => {
        const result = await build({ "broken.yaml": "openapi: 3.0.3\npaths: [unclosed", "TaskController.java": controller }).discoverWorkspace();

        assert.equal(result.endpoints.length, 2);
    });

    test("hides the 'no specification' notice when source discovery found APIs", async () => {
        const result = await build({ "TaskController.java": controller }).discoverWorkspace();

        assert.equal(result.warnings.some(w => /No supported OpenAPI/.test(w)), false);
    });

    test("reports unsupported Swagger 2.0 documents", async () => {
        const swagger = JSON.stringify({ swagger: "2.0", info: { title: "x", version: "1" }, paths: {} });
        const result = await build({ "swagger.json": swagger }).discoverWorkspace();

        assert.equal(result.endpoints.length, 0);
        assert.ok(result.warnings.length > 0);
    });

    test("explains when no workspace is open", async () => {
        const service = new ApiDiscoveryService(new AnalysisEngine(createDefaultRegistry()), () => undefined);
        const result = await service.discoverWorkspace();

        assert.deepEqual(result.endpoints, []);
        assert.match(result.warnings[0], /No workspace is open/);
    });

    test("stops early when cancelled", async () => {
        const controllerSignal = new AbortController();
        controllerSignal.abort();

        const result = await build({ "TaskController.java": controller }).discoverWorkspace(controllerSignal.signal);

        assert.deepEqual(result.endpoints, []);
    });
});
