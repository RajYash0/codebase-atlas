import * as assert from "node:assert/strict";
import * as vscode from "vscode";

import { ApiDiscoveryService } from "../api-explorer/discovery/apiDiscoveryService";
import { DiscoveryManager } from "../api-explorer/discovery/discoveryManager";
import type { DiscoveryFile, DiscoveryFileSystem } from "../api-explorer/discovery/discoveryManager";
import { SpringDiscovery } from "../api-explorer/discovery/springDiscovery";
import type { SourceFileSystem } from "../api-explorer/discovery/springDiscovery";

const root = vscode.Uri.file("/ws");

function file(name: string): DiscoveryFile {
    return { uri: vscode.Uri.joinPath(root, name), relativePath: name };
}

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

function build(
    contents: Record<string, string>,
    options: { failOpenApi?: boolean } = {},
): ApiDiscoveryService {
    const names = Object.keys(contents);
    const read = async (uri: vscode.Uri): Promise<Uint8Array> => {
        const key = names.find(n => uri.path.endsWith(`/${n}`));

        if (!key) {
            throw new Error("missing");
        }

        return Buffer.from(contents[key]);
    };

    const specFs: DiscoveryFileSystem = {
        hasWorkspace: () => true,
        findFiles: async () => {
            if (options.failOpenApi) {
                throw new Error("boom");
            }

            return names.filter(n => /\.(ya?ml|json)$/.test(n)).map(file);
        },
        readFile: read,
    };

    const javaFs: SourceFileSystem = {
        hasWorkspace: () => true,
        findJavaFiles: async () => names.filter(n => n.endsWith(".java")).map(file),
        readFile: read,
    };

    return new ApiDiscoveryService(new DiscoveryManager(undefined, specFs), new SpringDiscovery(javaFs));
}

suite("ApiDiscoveryService", () => {
    test("combines OpenAPI and Spring discovery and corroborates matching routes", async () => {
        const service = build({
            "openapi.yaml": spec(["/api/tasks/{id}"]),
            "TaskController.java": controller,
        });

        const result = await service.discoverWorkspace();
        const get = result.endpoints.find(e => e.method === "GET");
        const del = result.endpoints.find(e => e.method === "DELETE");

        assert.equal(result.endpoints.length, 2);
        assert.equal(get?.framework, "openapi");
        assert.equal(get?.confidence, "high");
        assert.equal(get?.corroboratedBy?.[0].framework, "spring-boot");
        assert.equal(del?.framework, "spring-boot");
        assert.deepEqual(result.sourceFiles.sort(), ["TaskController.java", "openapi.yaml"]);
    });

    test("handles multiple specifications in one workspace", async () => {
        const service = build({
            "a.yaml": spec(["/a"]),
            "b.yaml": spec(["/b"]),
        });

        const result = await service.discoverWorkspace();

        assert.deepEqual(result.endpoints.map(e => e.path).sort(), ["/a", "/b"]);
    });

    test("reports duplicate routes defined in more than one specification", async () => {
        const service = build({
            "a.yaml": spec(["/same"]),
            "b.yaml": spec(["/same"]),
        });

        const result = await service.discoverWorkspace();

        assert.equal(result.endpoints.length, 2);
        assert.ok(result.warnings.some(w => /GET \/same is defined in more than one place|defined in 2 places/.test(w)), result.warnings.join("|"));
    });

    test("isolates a failing adapter", async () => {
        const service = build({ "TaskController.java": controller }, { failOpenApi: true });

        const result = await service.discoverWorkspace();

        assert.equal(result.endpoints.length, 2);
    });

    test("does not crash on a malformed specification", async () => {
        const service = build({
            "broken.yaml": "openapi: 3.0.3\npaths: [unclosed",
            "TaskController.java": controller,
        });

        const result = await service.discoverWorkspace();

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
});
