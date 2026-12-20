import * as assert from "node:assert/strict";

import type { NormalizedDependency } from "../../core";
import { analyzeFixture } from "./helpers";

async function deps(): Promise<NormalizedDependency[]> {
    return (await analyzeFixture("monorepo", { dependencies: true, imports: false, api: false })).dependencies;
}

function pick(all: NormalizedDependency[], root: string, name: string): NormalizedDependency | undefined {
    return all.find(d => d.projectRoot === root && d.name === name);
}

suite("Dependency providers", () => {
    test("npm: groups dependency types and takes resolved versions only from the lockfile", async () => {
        const all = await deps();

        assert.deepEqual(
            [pick(all, "apps/web", "react")?.type, pick(all, "apps/web", "react")?.versionRequirement, pick(all, "apps/web", "react")?.resolvedVersion],
            ["runtime", "^18.2.0", "18.2.0"],
        );
        assert.equal(pick(all, "apps/web", "vite")?.type, "dev");
        assert.equal(pick(all, "apps/web", "vite")?.resolvedVersion, "5.0.12");

        // Declared but not in the lockfile: no invented resolved version.
        assert.equal(pick(all, "apps/web", "react-dom")?.resolvedVersion, undefined);
        assert.equal(pick(all, "apps/api", "express")?.resolvedVersion, undefined);
        assert.equal(pick(all, "apps/api", "react")?.type, "peer");
    });

    test("npm: does not invent transitive dependencies from a lockfile", async () => {
        const all = await deps();

        assert.equal(all.some(d => d.name === "loose-envify"), false);
        assert.equal(all.filter(d => d.ecosystem === "node").every(d => d.scope === "direct"), true);
    });

    test("maven: reads scopes, resolves local properties and explains missing versions", async () => {
        const all = await deps();
        const root = "services/orders";

        assert.equal(pick(all, root, "com.fasterxml.jackson.core:jackson-databind")?.versionRequirement, "2.16.0");
        assert.equal(pick(all, root, "org.springframework.boot:spring-boot-starter-test")?.type, "test");

        const managed = pick(all, root, "org.springframework.boot:spring-boot-starter-web");
        assert.equal(managed?.versionRequirement, undefined);
        assert.equal(managed?.confidence, "medium");
        assert.match(managed?.notes?.join(" ") ?? "", /managed by a parent pom or BOM/);

        const external = pick(all, root, "com.example:odd");
        assert.equal(external?.versionRequirement, "${external.version}");
        assert.match(external?.notes?.join(" ") ?? "", /not resolved/);

        assert.equal(pick(all, root, "x:commented-out"), undefined);
    });

    test("python: normalizes names, pins resolve, ranges do not, and skipped lines are reported", async () => {
        const result = await analyzeFixture("monorepo", { dependencies: true, imports: false, api: false });
        const root = "services/ml";

        assert.equal(pick(result.dependencies, root, "fastapi")?.resolvedVersion, "0.110.0");
        assert.equal(pick(result.dependencies, root, "uvicorn")?.versionRequirement, ">=0.20");
        assert.equal(pick(result.dependencies, root, "uvicorn")?.resolvedVersion, undefined);
        assert.equal(pick(result.dependencies, root, "requests")?.type, "dev");
        assert.ok(result.warnings.some(w => w.code === "requirements-skipped"));
    });

    test("go: marks only go.mod's own indirect entries as transitive", async () => {
        const all = await deps();

        assert.equal(pick(all, "tools/cli", "github.com/spf13/cobra")?.scope, "direct");
        assert.equal(pick(all, "tools/cli", "github.com/inconshreveable/mousetrap")?.scope, "transitive");
        assert.equal(pick(all, "tools/cli", "github.com/spf13/cobra")?.resolvedVersion, "v1.8.0");
    });

    test("ecosystems without a provider produce no dependencies and no fabricated data", async () => {
        const result = await analyzeFixture("monorepo", { dependencies: true, imports: false, api: false });

        assert.deepEqual([...new Set(result.dependencies.map(d => d.ecosystem))].sort(), ["go", "java", "node", "python"]);
    });

    test("an invalid manifest yields a warning and no dependencies", async () => {
        const result = await analyzeFixture("malformed", { dependencies: true, imports: false, api: false });

        assert.deepEqual(result.dependencies, []);
        assert.ok(result.warnings.some(w => w.code === "manifest-invalid"));
    });
});
