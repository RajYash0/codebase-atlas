import * as assert from "node:assert/strict";

import { AnalysisEngine, createDefaultRegistry, createMemoryFileSystem } from "../../core";
import { analyzeFixture } from "./helpers";

async function edges(files: Record<string, string>): Promise<string[]> {
    const result = await new AnalysisEngine(createDefaultRegistry()).analyze({
        fileSystem: createMemoryFileSystem(files),
        include: { dependencies: false, imports: true, api: false },
    });

    return result.imports.map(e => `${e.source} -> ${e.target} (${e.type})`).sort();
}

suite("Import graph", () => {
    test("resolves relative TypeScript and Java imports in the fixture monorepo", async () => {
        const result = await analyzeFixture("monorepo", { dependencies: false, imports: true, api: false });

        assert.deepEqual(
            result.imports.map(e => [e.source, e.target, e.type, e.confidence]),
            [
                ["apps/web/src/App.tsx", "apps/web/src/components/Button.tsx", "javascript-import", "high"],
                ["services/orders/src/main/java/com/acme/orders/OrderController.java", "services/orders/src/main/java/com/acme/orders/OrderService.java", "java-import", "high"],
            ],
        );
    });

    test("handles index files, extension probing, re-exports and dynamic import()", async () => {
        assert.deepEqual(
            await edges({
                "src/a.ts": "import x from './lib';\nexport * from './b';\nconst m = await import('./c.js');",
                "src/lib/index.ts": "",
                "src/b.ts": "",
                "src/c.js": "",
            }),
            [
                "src/a.ts -> src/b.ts (javascript-import)",
                "src/a.ts -> src/c.js (javascript-import)",
                "src/a.ts -> src/lib/index.ts (javascript-import)",
            ],
        );
    });

    test("ignores package imports and unresolved relative imports", async () => {
        assert.deepEqual(await edges({ "a.ts": "import React from 'react';\nimport './missing';" }), []);
    });

    test("matches case-insensitively like earlier versions but returns the real path", async () => {
        assert.deepEqual(await edges({ "src/A.ts": "import './Util'", "src/util.ts": "" }), [
            "src/A.ts -> src/util.ts (javascript-import)",
        ]);
    });

    test("java: prefers the package-matching file and falls back to the class name", async () => {
        const result = await new AnalysisEngine(createDefaultRegistry()).analyze({
            fileSystem: createMemoryFileSystem({
                "a/Main.java": "import com.one.Util;\nimport org.other.Helper;\nimport com.skip.*;",
                "src/com/one/Util.java": "",
                "src/com/two/Util.java": "",
                "weird/Helper.java": "",
            }),
            include: { dependencies: false, imports: true, api: false },
        });

        const byTarget = Object.fromEntries(result.imports.map(e => [e.target, e.confidence]));

        assert.deepEqual(byTarget, { "src/com/one/Util.java": "high", "weird/Helper.java": "medium" });
    });

    test("a file never depends on itself", async () => {
        assert.deepEqual(await edges({ "a.ts": "import './a'" }), []);
    });
});

suite("JS imports with .js specifiers", () => {
    test("resolves to TypeScript sources, preferring an exact file", async () => {
        const result = await new AnalysisEngine(createDefaultRegistry()).analyze({
            fileSystem: createMemoryFileSystem({
                "src/main.ts": "import './a.js';\nimport './view.jsx';\nimport './real.js';",
                "src/a.ts": "",
                "src/view.tsx": "",
                "src/real.js": "",
                "src/real.ts": "",
            }),
            include: { dependencies: false, imports: true, api: false },
        });

        assert.deepEqual(
            result.imports.map(edge => edge.target).sort(),
            ["src/a.ts", "src/real.js", "src/view.tsx"],
        );
    });
});
