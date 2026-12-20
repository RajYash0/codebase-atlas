import * as assert from "node:assert/strict";

import { AnalysisEngine, createDefaultRegistry, createMemoryFileSystem } from "../../core";
import type { AnalysisResult, TechnologyFinding } from "../../core";
import { analyzeFixture } from "./helpers";

const DETECT_ONLY = { dependencies: false, imports: false, api: false };

function find(result: AnalysisResult, id: string, root: string): TechnologyFinding | undefined {
    return result.technologies.find(t => t.id === id && t.projectRoot === root);
}

async function detect(files: Record<string, string>): Promise<AnalysisResult> {
    return new AnalysisEngine(createDefaultRegistry()).analyze({
        fileSystem: createMemoryFileSystem(files),
        include: DETECT_ONLY,
    });
}

suite("Technology detection", () => {
    test("finds every project in a polyglot monorepo and attributes technologies to the right one", async () => {
        const result = await analyzeFixture("monorepo", DETECT_ONLY);

        assert.deepEqual(
            result.projects.map(p => `${p.ecosystem}:${p.root}`),
            ["node:.", "node:apps/api", "node:apps/web", "python:services/ml", "java:services/orders", "go:tools/cli"],
        );
        assert.equal(result.projects[0].isWorkspaceRoot, true);

        assert.equal(find(result, "react", "apps/web")?.status, "detected");
        assert.equal(find(result, "vite", "apps/web")?.status, "detected");
        assert.equal(find(result, "express", "apps/api")?.status, "detected");
        assert.equal(find(result, "spring-boot", "services/orders")?.status, "detected");
        assert.equal(find(result, "spring-web", "services/orders")?.status, "detected");
        assert.equal(find(result, "maven", "services/orders")?.status, "detected");
        assert.equal(find(result, "fastapi", "services/ml")?.status, "detected");
        assert.equal(find(result, "go", "tools/cli")?.status, "detected");

        // Technologies are not attributed to projects that do not use them.
        assert.equal(find(result, "react", "services/orders"), undefined);
        assert.equal(find(result, "express", "apps/web"), undefined);
        assert.equal(find(result, "spring-boot", "apps/api"), undefined);
    });

    test("distinguishes a declared dependency from a peer-only one", async () => {
        const result = await analyzeFixture("monorepo", DETECT_ONLY);
        const peerReact = find(result, "react", "apps/api");

        assert.equal(peerReact?.status, "strongly-inferred");
        assert.equal(peerReact?.confidence, "medium");
        assert.match(peerReact?.notes?.join(" ") ?? "", /peer dependency/);
    });

    test("reports languages without an adapter as unsupported", async () => {
        const result = await analyzeFixture("monorepo", DETECT_ONLY);
        const kotlin = result.technologies.find(t => t.id === "kotlin");

        assert.equal(kotlin?.status, "unsupported");
        assert.match(kotlin?.notes?.join(" ") ?? "", /No Atlas adapter understands Kotlin/);
    });

    test("reports conflicting build files as ambiguous while still detecting both", async () => {
        const result = await analyzeFixture("ambiguous", DETECT_ONLY);
        const ambiguous = result.technologies.find(t => t.id === "maven-or-gradle");

        assert.equal(ambiguous?.status, "ambiguous");
        assert.deepEqual(ambiguous?.alternatives, ["maven", "gradle"]);
        assert.equal(find(result, "maven", ".")?.status, "detected");
        assert.equal(find(result, "gradle", ".")?.status, "detected");
    });

    test("only weakly infers a language that has source files but no manifest", async () => {
        const result = await analyzeFixture("ambiguous", DETECT_ONLY);
        const python = result.technologies.find(t => t.id === "python");

        assert.equal(python?.status, "weakly-inferred");
        assert.equal(python?.confidence, "low");
        assert.equal(python?.projectRoot, ".");
        assert.deepEqual(result.projects.filter(p => p.ecosystem === "python"), []);
    });

    test("does not claim a framework from a bare manifest", async () => {
        const result = await detect({ "package.json": JSON.stringify({ name: "plain" }) });

        assert.deepEqual(
            result.technologies.filter(t => t.kind === "framework"),
            [],
        );
    });

    test("infers a framework from its config file only as strongly inferred", async () => {
        const result = await detect({ "package.json": "{}", "next.config.js": "module.exports = {}" });
        const next = find(result, "next", ".");

        assert.equal(next?.status, "strongly-inferred");
        assert.match(next?.notes?.join(" ") ?? "", /configuration file only/);
    });

    test("ignores Spring Boot mentioned only in comments", async () => {
        const pom = "<project><!-- <parent><artifactId>spring-boot-starter-parent</artifactId></parent> --><artifactId>x</artifactId></project>";
        const gradle = "// id 'org.springframework.boot' version '3.2.0'\n/* implementation 'org.springframework.boot:spring-boot-starter-web' */\nplugins { id 'java' }";

        assert.equal(find(await detect({ "pom.xml": pom }), "spring-boot", "."), undefined);
        assert.equal(find(await detect({ "build.gradle": gradle }), "spring-boot", "."), undefined);
    });

    test("detects Spring Boot from Gradle", async () => {
        const result = await detect({
            "build.gradle": "plugins { id 'org.springframework.boot' version '3.2.0' }\ndependencies { implementation 'org.springframework.boot:spring-boot-starter-web' }",
        });

        assert.equal(find(result, "spring-boot", ".")?.status, "detected");
        assert.equal(find(result, "spring-web", ".")?.status, "detected");
    });

    test("detects Python frameworks case-insensitively and Django through manage.py", async () => {
        const result = await detect({
            "a/requirements.txt": "Flask==3.0.0\n",
            "b/manage.py": "os.environ.setdefault('DJANGO_SETTINGS_MODULE', 'x.settings')",
            "b/pyproject.toml": "[project]\nname = 'b'\n",
        });

        assert.equal(find(result, "flask", "a")?.status, "detected");
        assert.equal(find(result, "django", "b")?.status, "strongly-inferred");
    });

    test("reports unreadable manifests as warnings without throwing", async () => {
        const result = await analyzeFixture("malformed", DETECT_ONLY);

        assert.ok(result.warnings.some(w => w.code === "manifest-invalid" && w.file === "package.json"));
        assert.ok(result.warnings.some(w => w.code === "manifest-invalid" && w.file === "pom.xml"));
        assert.equal(result.cancelled, false);
    });

    test("an empty workspace has nothing to report", async () => {
        const result = await analyzeFixture("empty", DETECT_ONLY);

        assert.deepEqual([result.projects, result.technologies, result.warnings], [[], [], []]);
    });

    test("Go, Rust, C#, PHP and Ruby are recognized from manifests and marked detection-only", async () => {
        const result = await detect({
            "go.mod": "module x\n", "Cargo.toml": "[package]\nname='x'\n", "App/App.csproj": "<Project/>",
            "composer.json": "{}", "Gemfile": "source 'https://rubygems.org'",
        });

        for (const id of ["go", "rust", "csharp", "php", "ruby"]) {
            assert.equal(result.technologies.find(t => t.id === id)?.status, "detected", id);
            assert.equal(
                result.capabilities.find(c => c.technology === id && c.capability === "detection")?.level,
                "detection-only",
                id,
            );
        }
    });
});
