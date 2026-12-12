import * as assert from "node:assert/strict";
import * as vscode from "vscode";

import { SpringDiscovery } from "../api-explorer/discovery/springDiscovery";
import type { SourceFileSystem } from "../api-explorer/discovery/springDiscovery";

const root = vscode.Uri.file("/ws");

function system(files: Record<string, string | Error>, hasWorkspace = true): SourceFileSystem {
    return {
        hasWorkspace: () => hasWorkspace,
        findJavaFiles: async () =>
            Object.keys(files).map(name => ({ uri: vscode.Uri.joinPath(root, name), relativePath: name })),
        readFile: async uri => {
            const entry = files[uri.path.replace("/ws/", "")];

            if (entry instanceof Error) {
                throw entry;
            }

            return Buffer.from(entry);
        },
    };
}

const controller = `@RestController public class C { @GetMapping("/x") public String x() { return ""; } }`;

suite("SpringDiscovery", () => {
    test("returns nothing without a workspace", async () => {
        const result = await new SpringDiscovery(system({}, false)).discoverWorkspace();

        assert.equal(result.endpoints.length, 0);
    });

    test("finds controllers and skips ordinary classes", async () => {
        const result = await new SpringDiscovery(system({
            "C.java": controller,
            "Util.java": "public class Util { }",
        })).discoverWorkspace();

        assert.equal(result.endpoints.length, 1);
        assert.deepEqual(result.sourceFiles, ["C.java"]);
    });

    test("reports unreadable files and keeps going", async () => {
        const result = await new SpringDiscovery(system({
            "Bad.java": new Error("denied"),
            "C.java": controller,
        })).discoverWorkspace();

        assert.equal(result.endpoints.length, 1);
        assert.match(result.warnings[0], /Could not read Bad\.java: denied/);
    });

    test("skips very large files with a warning", async () => {
        const result = await new SpringDiscovery(system({
            "Huge.java": controller + " ".repeat(1024 * 1024 + 1),
        })).discoverWorkspace();

        assert.equal(result.endpoints.length, 0);
        assert.match(result.warnings[0], /larger than 1 MB/);
    });

    test("stops when cancelled", async () => {
        const result = await new SpringDiscovery(system({ "C.java": controller }))
            .discoverWorkspace(() => true);

        assert.equal(result.endpoints.length, 0);
        assert.match(result.warnings[0], /cancelled/);
    });
});
