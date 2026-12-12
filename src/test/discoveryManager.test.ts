import * as assert from "node:assert/strict";
import * as vscode from "vscode";

import {
    DiscoveryManager,
    type DiscoveryFile,
    type DiscoveryFileSystem,
} from "../api-explorer/discovery/discoveryManager";

suite("DiscoveryManager", () => {
    const workspaceRoot = vscode.Uri.file("/test-workspace");

    const openApiFile = vscode.Uri.joinPath(
        workspaceRoot,
        "openapi.yaml",
    );

    const packageFile = vscode.Uri.joinPath(
        workspaceRoot,
        "package.json",
    );

    const swaggerFile = vscode.Uri.joinPath(
        workspaceRoot,
        "swagger.json",
    );

    const validSpecification = [
        "openapi: 3.0.3",
        "info:",
        "  title: Test API",
        "  version: 1.0.0",
        "paths:",
        "  /tasks:",
        "    get:",
        "      operationId: getTasks",
        "      responses:",
        '        "200":',
        "          description: Success",
    ].join("\n");

    const files: DiscoveryFile[] = [
        {
            uri: openApiFile,
            relativePath: "openapi.yaml",
        },
        {
            uri: packageFile,
            relativePath: "package.json",
        },
    ];

    let fileContents: Map<string, Uint8Array>;
    let fileSystem: DiscoveryFileSystem;
    let manager: DiscoveryManager;

    setup(() => {
        fileContents = new Map<string, Uint8Array>([
            [
                openApiFile.toString(),
                Buffer.from(validSpecification),
            ],
            [
                packageFile.toString(),
                Buffer.from(
                    JSON.stringify({
                        name: "test-project",
                        version: "1.0.0",
                    }),
                ),
            ],
        ]);

        fileSystem = {
            hasWorkspace: () => true,
            findFiles: async () => files,

            readFile: async (uri) => {
                const content = fileContents.get(uri.toString());

                if (!content) {
                    throw new Error(
                        `Unexpected file: ${uri.fsPath}`,
                    );
                }

                return content;
            },
        };

        manager = new DiscoveryManager(undefined, fileSystem);
    });

    test(
        "discovers OpenAPI documents and ignores ordinary JSON files",
        async () => {
            const result = await manager.discoverWorkspace();

            assert.equal(result.sourceFiles.length, 1);
            assert.equal(result.endpoints.length, 1);

            assert.equal(result.endpoints[0].method, "GET");
            assert.equal(result.endpoints[0].path, "/tasks");
            assert.equal(
                result.endpoints[0].operationId,
                "getTasks",
            );

            assert.deepEqual(result.warnings, []);
        },
    );

    test("discovers a manually selected specification", async () => {
        const result = await manager.discoverFile(openApiFile);

        assert.equal(result.sourceFiles.length, 1);
        assert.equal(result.endpoints.length, 1);
        assert.equal(result.endpoints[0].path, "/tasks");

        assert.deepEqual(result.warnings, []);
    });

    test("rejects unsupported file extensions", async () => {
        const textFile = vscode.Uri.joinPath(
            workspaceRoot,
            "readme.txt",
        );

        const result = await manager.discoverFile(textFile);

        assert.equal(result.endpoints.length, 0);
        assert.equal(result.sourceFiles.length, 0);

        assert.match(
            result.warnings[0],
            /Unsupported specification file type/,
        );
    });

    test("reports unsupported Swagger 2.0 specifications", async () => {
        fileContents.set(
            swaggerFile.toString(),
            Buffer.from(
                JSON.stringify({
                    swagger: "2.0",
                    info: {
                        title: "Legacy API",
                        version: "1.0.0",
                    },
                    paths: {},
                }),
            ),
        );

        const result = await manager.discoverFile(swaggerFile);

        assert.equal(result.endpoints.length, 0);
        assert.equal(result.sourceFiles.length, 0);

        assert.match(
            result.warnings[0],
            /OpenAPI 3\.x/,
        );
    });

    test("returns a warning when no workspace is open", async () => {
    const noWorkspaceFileSystem: DiscoveryFileSystem = {
        hasWorkspace: () => false,

        findFiles: async () => [],

        readFile: async () => {
            throw new Error("No file should be read");
        },
    };

    const noWorkspaceManager = new DiscoveryManager(
        undefined,
        noWorkspaceFileSystem,
    );

    const result = await noWorkspaceManager.discoverWorkspace();

    assert.equal(result.endpoints.length, 0);
    assert.equal(result.sourceFiles.length, 0);

    assert.match(
        result.warnings[0],
        /No workspace is open/,
    );
});
});