import * as assert from "node:assert/strict";

import { AnalysisEngine, FileIndex, createDefaultRegistry, createMemoryFileSystem } from "../../core";
import { createSpringBootProvider } from "../../core/api/springBootProvider";
import { analyzeFixture } from "./helpers";

const controller = `@RestController public class C { @GetMapping("/x") public String x() { return ""; } }`;

async function discover(files: Record<string, string>, signal?: AbortSignal): ReturnType<typeof analyzeFixture> {
    return new AnalysisEngine(createDefaultRegistry()).analyze({
        fileSystem: createMemoryFileSystem(files),
        include: { dependencies: false, imports: false, api: true },
        signal,
    });
}

suite("API discovery providers", () => {
    test("merges OpenAPI and Spring Boot results with provenance (v0.0.6 behavior preserved)", async () => {
        const result = await analyzeFixture("monorepo", { dependencies: false, imports: false, api: true });
        const get = result.api.endpoints.find(e => e.method === "GET" && e.path.startsWith("/api/orders"));
        const remove = result.api.endpoints.find(e => e.method === "DELETE");
        const shipments = result.api.endpoints.find(e => e.path === "/api/shipments");

        assert.equal(result.api.endpoints.length, 3);

        // Spec and controller agree: one endpoint, spec details kept, source corroborates.
        assert.equal(get?.framework, "openapi");
        assert.equal(get?.summary, "Get an order");
        assert.equal(get?.confidence, "high");
        assert.equal(get?.source?.filePath, "docs/openapi.yaml");
        assert.equal(get?.corroboratedBy?.[0].framework, "spring-boot");
        assert.equal(get?.corroboratedBy?.[0].location.handlerName, "get");

        assert.equal(remove?.framework, "spring-boot");
        assert.equal(remove?.path, "/api/orders/{id}");
        assert.equal(remove?.source?.line, 13);

        assert.equal(shipments?.framework, "openapi");
        assert.equal(shipments?.corroboratedBy, undefined);
    });

    test("Spring confidence semantics are unchanged", async () => {
        const result = await discover({
            "A.java": "@RestController public class A { @RequestMapping(\"/any\") public String a() { return \"\"; } @GetMapping(P.X) public String b() { return \"\"; } }",
            "B.java": "@Controller public class B { @GetMapping(\"/view\") public String v() { return \"\"; } }",
        });
        const byPath = (p: string) => result.api.endpoints.find(e => e.path === p);

        assert.equal(byPath("/any")?.confidence, "low");
        assert.match(byPath("/any")?.notes?.join(" ") ?? "", /No HTTP method/);
        assert.equal(byPath("/view")?.confidence, "low");
        assert.ok(result.api.warnings.some(w => /could not be fully resolved/.test(w)));
    });

    test("multiple specifications and duplicate routes", async () => {
        const spec = (path: string): string => `openapi: 3.0.3\ninfo: {title: t, version: '1'}\npaths:\n  ${path}:\n    get:\n      responses:\n        '200': {description: ok}\n`;
        const result = await discover({ "a.yaml": spec("/same"), "b.yaml": spec("/same"), "c.yaml": spec("/other") });

        assert.equal(result.api.endpoints.length, 3);
        assert.ok(result.api.warnings.some(w => /GET \/same is defined in/.test(w)));
    });

    test("unsupported and malformed specifications are reported, never thrown", async () => {
        const result = await discover({
            "swagger.json": JSON.stringify({ swagger: "2.0", info: { title: "x", version: "1" }, paths: {} }),
            "broken.yaml": "openapi: 3.0.3\npaths: [unclosed",
            "package-lock.json": JSON.stringify({ lockfileVersion: 3 }),
            "C.java": controller,
        });

        assert.equal(result.api.endpoints.length, 1);
        assert.ok(result.api.warnings.some(w => /swagger/i.test(w) || /2\.0/.test(w)));
        assert.equal(result.cancelled, false);
    });

    test("reports when nothing was found", async () => {
        const result = await discover({ "README.md": "# empty" });

        assert.deepEqual(result.api.endpoints, []);
        assert.ok(result.api.warnings.some(w => /No supported OpenAPI/.test(w)));
    });

    test("spring provider reports unreadable and oversized files and keeps going", async () => {
        const result = await discover({ "Huge.java": `${controller}${" ".repeat(1024 * 1024 + 1)}`, "C.java": controller });

        assert.equal(result.api.endpoints.length, 1);
        assert.ok(result.api.warnings.some(w => /Skipped Huge\.java/.test(w)));
    });

    test("spring provider stops when cancelled", async () => {
        const provider = createSpringBootProvider();
        const controllerSignal = new AbortController();
        controllerSignal.abort();

        const fileSystem = createMemoryFileSystem({ "C.java": controller });
        const files = await FileIndex.build(fileSystem, controllerSignal.signal);
        const result = await provider.discover({ files, signal: controllerSignal.signal, workspaceName: "w", projects: [], technologies: [] });

        assert.deepEqual(result.endpoints, []);
        assert.match(result.warnings[0], /cancelled/);
    });

    test("providers are selected by capability, not by file extension alone", async () => {
        const result = await discover({ "notes.txt": "@RestController is just words here" });

        assert.equal(result.runs.find(r => r.adapterId === "spring-boot-provider")?.status, "skipped");
        assert.deepEqual(result.api.endpoints, []);
    });
});
