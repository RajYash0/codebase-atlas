import * as assert from "node:assert/strict";

import { runCli } from "../../cli/atlas";
import { fixturePath } from "./helpers";

async function cli(...args: string[]): Promise<{ code: number; out: string; err: string }> {
    let out = "";
    let err = "";
    const code = await runCli(args, { stdout: t => { out += t; }, stderr: t => { err += t; } });
    return { code, out, err };
}

suite("CLI (same core as the extension)", () => {
    test("scan prints projects, technologies and uncertainty", async () => {
        const { code, out } = await cli("scan", fixturePath("monorepo"));

        assert.equal(code, 0);
        assert.match(out, /Spring Boot — detected/);
        assert.match(out, /Kotlin — UNSUPPORTED/);
        assert.match(out, /WORKSPACE-WIDE/);
    });

    test("scan --json is machine readable", async () => {
        const { out } = await cli("scan", fixturePath("monorepo"), "--json");
        const parsed = JSON.parse(out) as { projects: unknown[]; technologies: Array<{ id: string }> };

        assert.equal(parsed.projects.length, 6);
        assert.ok(parsed.technologies.some(t => t.id === "fastapi"));
    });

    test("deps lists declared dependencies and optionally file imports", async () => {
        const { out } = await cli("deps", fixturePath("monorepo"), "--imports");

        assert.match(out, /react \^18\.2\.0 → 18\.2\.0/);
        assert.match(out, /go\.mod|github\.com\/spf13\/cobra v1\.8\.0 → v1\.8\.0/);
        assert.match(out, /apps\/web\/src\/App\.tsx -> apps\/web\/src\/components\/Button\.tsx/);
    });

    test("api lists endpoints with provenance", async () => {
        const { out } = await cli("api", fixturePath("monorepo"));

        assert.match(out, /API endpoints: 3/);
        assert.match(out, /DELETE\s+\/api\/orders\/\{id\}\s+\[spring-boot, high\]/);
    });

    test("capabilities, help and bad input", async () => {
        assert.match((await cli("capabilities")).out, /spring-boot\s+api-discovery\s+supported/);
        assert.equal((await cli("help")).code, 0);
        assert.equal((await cli()).code, 1);

        const unknown = await cli("graph");
        assert.equal(unknown.code, 1);
        assert.match(unknown.err, /Unknown command "graph"/);
    });
});
