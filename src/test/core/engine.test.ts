import * as assert from "node:assert/strict";

import {
    AdapterRegistry,
    AnalysisEngine,
    createDefaultRegistry,
    createMemoryFileSystem,
} from "../../core";
import type {
    ApiDiscoveryProvider,
    DependencyAnalyzer,
    ProjectDetector,
    WorkspaceFileSystem,
} from "../../core";
import { stable } from "./helpers";

const meta = (id: string): { id: string; displayName: string; capabilities: [] } => ({
    id,
    displayName: id,
    capabilities: [],
});

const nodeFiles = { "package.json": JSON.stringify({ name: "x", dependencies: { react: "^18" } }) };

function throwingDetector(id: string): ProjectDetector {
    return { ...meta(id), detect: async () => { throw new Error("boom"); } };
}

suite("AnalysisEngine", () => {
    test("one failing detector does not stop the others", async () => {
        const registry = createDefaultRegistry().registerDetector(throwingDetector("aaa-broken"));
        const result = await new AnalysisEngine(registry).analyze({ fileSystem: createMemoryFileSystem(nodeFiles) });

        assert.ok(result.technologies.some(t => t.id === "react" && t.status === "detected"));
        assert.deepEqual(result.runs.find(r => r.adapterId === "aaa-broken")?.status, "failed");
        assert.ok(result.warnings.some(w => w.code === "adapter-failed" && /boom/.test(w.message)));
    });

    test("a dependency analyzer failing for one project keeps the other projects", async () => {
        const flaky: DependencyAnalyzer = {
            ...meta("flaky-deps"),
            ecosystem: "node",
            supports: () => true,
            analyze: async (_context, project) => {
                if (project.root === "a") {
                    throw new Error("bad manifest");
                }

                return {
                    dependencies: [{
                        name: "ok", ecosystem: "node", type: "runtime", scope: "direct",
                        manifest: `${project.root}/package.json`, projectRoot: project.root,
                        confidence: "high", analyzer: "flaky-deps",
                    }],
                    warnings: [],
                };
            },
        };

        const registry = createDefaultRegistry().registerDependencyAnalyzer(flaky);
        const result = await new AnalysisEngine(registry).analyze({
            fileSystem: createMemoryFileSystem({ "a/package.json": "{}", "b/package.json": "{}" }),
        });

        assert.deepEqual(result.dependencies.filter(d => d.analyzer === "flaky-deps").map(d => d.projectRoot), ["b"]);
        assert.equal(result.runs.find(r => r.adapterId === "flaky-deps")?.status, "failed");
    });

    test("a failing API provider is isolated and the others still run", async () => {
        const broken: ApiDiscoveryProvider = {
            ...meta("broken-api"),
            appliesTo: () => true,
            discover: async () => { throw new Error("provider exploded"); },
        };

        const result = await new AnalysisEngine(createDefaultRegistry().registerApiProvider(broken)).analyze({
            fileSystem: createMemoryFileSystem({
                "api.yaml": "openapi: 3.0.3\ninfo: {title: t, version: '1'}\npaths:\n  /ok:\n    get:\n      responses:\n        '200': {description: ok}\n",
            }),
        });

        assert.deepEqual(result.api.endpoints.map(e => e.path), ["/ok"]);
        assert.equal(result.runs.find(r => r.adapterId === "broken-api")?.status, "failed");
    });

    test("skips API providers that do not apply", async () => {
        const result = await new AnalysisEngine(createDefaultRegistry()).analyze({
            fileSystem: createMemoryFileSystem({ "README.md": "# hi" }),
        });

        const spring = result.runs.find(r => r.adapterId === "spring-boot-provider");

        assert.equal(spring?.status, "skipped");
        assert.match(spring?.message ?? "", /Not applicable/);
    });

    test("a pre-cancelled analysis runs nothing and says so", async () => {
        const controller = new AbortController();
        controller.abort();

        const result = await new AnalysisEngine(createDefaultRegistry()).analyze({
            fileSystem: createMemoryFileSystem(nodeFiles),
            signal: controller.signal,
        });

        assert.equal(result.cancelled, true);
        assert.equal(result.technologies.length, 0);
        assert.ok(result.runs.every(r => r.status === "cancelled" || r.status === "skipped"));
    });

    test("cancelling during detection keeps partial results and skips later phases", async () => {
        const controller = new AbortController();
        const cancelling: ProjectDetector = {
            ...meta("aaa-cancels"),
            detect: async () => { controller.abort(); return { projects: [], technologies: [], warnings: [] }; },
        };

        const result = await new AnalysisEngine(new AdapterRegistry().registerDetector(cancelling)
            .registerDependencyAnalyzer({
                ...meta("deps"), ecosystem: "node", supports: () => true,
                analyze: async () => { throw new Error("must not run"); },
            })).analyze({ fileSystem: createMemoryFileSystem(nodeFiles), signal: controller.signal });

        assert.equal(result.cancelled, true);
        assert.equal(result.runs.find(r => r.adapterId === "aaa-cancels")?.status, "cancelled");
        assert.equal(result.warnings.length, 0);
    });

    test("reports ordered progress ending with done", async () => {
        const phases: string[] = [];
        const steps: number[] = [];

        await new AnalysisEngine(createDefaultRegistry()).analyze({
            fileSystem: createMemoryFileSystem(nodeFiles),
            include: { dependencies: true, imports: true, api: true },
            onProgress: event => { phases.push(event.phase); steps.push(event.step); },
        });

        assert.deepEqual(phases, ["indexing", "detecting", "dependencies", "imports", "api", "done"]);
        assert.deepEqual(steps, [1, 2, 3, 4, 5, 6]);
    });

    test("results do not depend on adapter registration order", async () => {
        const forward = createDefaultRegistry();
        const reverse = new AdapterRegistry();
        const adapters = [...forward.detectors, ...forward.dependencyAnalyzers, ...forward.importAnalyzers, ...forward.apiProviders].reverse();

        for (const adapter of adapters) {
            if ("detect" in adapter) { reverse.registerDetector(adapter); }
            else if ("supports" in adapter) { reverse.registerDependencyAnalyzer(adapter); }
            else if ("discover" in adapter) { reverse.registerApiProvider(adapter); }
            else { reverse.registerImportAnalyzer(adapter); }
        }

        const files = createMemoryFileSystem({
            ...nodeFiles,
            "svc/pom.xml": "<project><artifactId>svc</artifactId></project>",
            "tool.py": "print(1)",
        });
        const include = { dependencies: true, imports: true, api: true };

        const a = await new AnalysisEngine(forward).analyze({ fileSystem: files, include });
        const b = await new AnalysisEngine(reverse).analyze({ fileSystem: files, include });

        assert.deepEqual(stable(a), stable(b));
    });

    test("merges duplicate findings: strongest status wins and evidence is combined", async () => {
        const finding = (status: "detected" | "weakly-inferred", detail: string, by: string): ProjectDetector => ({
            ...meta(by),
            detect: async () => ({
                projects: [],
                technologies: [{
                    id: "thing", name: "Thing", kind: "framework", status,
                    confidence: status === "detected" ? "high" : "low", projectRoot: ".",
                    evidence: [{ kind: "dependency", file: "f", detail }], detectedBy: [by],
                }],
                warnings: [],
            }),
        });

        const registry = new AdapterRegistry().registerDetector(finding("weakly-inferred", "weak", "a-weak")).registerDetector(finding("detected", "strong", "b-strong"));
        const result = await new AnalysisEngine(registry).analyze({ fileSystem: createMemoryFileSystem({}) });
        const thing = result.technologies.filter(t => t.id === "thing");

        assert.equal(thing.length, 1);
        assert.equal(thing[0].status, "detected");
        assert.equal(thing[0].confidence, "high");
        assert.deepEqual(thing[0].evidence.map(e => e.detail).sort(), ["strong", "weak"]);
        assert.deepEqual(thing[0].detectedBy, ["a-weak", "b-strong"]);
    });

    test("never lists ignored directories or reads real .env files", async () => {
        const reads: string[] = [];
        const base = createMemoryFileSystem({
            ".env": "SECRET=1",
            ".env.production": "SECRET=2",
            ".env.example": "SECRET=",
            "node_modules/x/package.json": "{}",
            "target/classes/Foo.java": "class Foo {}",
            "package.json": "{}",
        });
        const fileSystem: WorkspaceFileSystem = {
            listFiles: base.listFiles,
            readText: async file => { reads.push(file); return base.readText(file); },
        };

        const result = await new AnalysisEngine(createDefaultRegistry()).analyze({ fileSystem });

        assert.equal(result.filesIndexed, 2); // package.json and .env.example
        assert.deepEqual(reads.filter(file => file.startsWith(".env") && file !== ".env.example"), []);
        assert.deepEqual(reads.filter(file => file.includes("node_modules") || file.includes("target/")), []);
    });

    test("reports a file limit instead of silently truncating", async () => {
        const files: Record<string, string> = {};

        for (let i = 0; i < 10; i++) {
            files[`f${i}.txt`] = "x";
        }

        const result = await new AnalysisEngine(createDefaultRegistry()).analyze({
            fileSystem: createMemoryFileSystem(files),
            maxFiles: 5,
        });

        assert.equal(result.truncated, true);
        assert.equal(result.filesIndexed, 5);
        assert.ok(result.warnings.some(w => w.code === "file-limit"));
    });

    test("survives a workspace that cannot be listed", async () => {
        const result = await new AnalysisEngine(createDefaultRegistry()).analyze({
            fileSystem: { listFiles: async () => { throw new Error("disk gone"); }, readText: async () => "" },
        });

        assert.ok(result.warnings.some(w => w.code === "index-failed" && /disk gone/.test(w.message)));
        assert.equal(result.projects.length, 0);
    });
});
