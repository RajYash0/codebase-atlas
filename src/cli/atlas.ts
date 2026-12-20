#!/usr/bin/env node
/**
 * Minimal Codebase Atlas command line, built on the same universal core the
 * VS Code extension uses. It never imports "vscode".
 *
 *   atlas scan [dir] [--json]
 *   atlas deps [dir] [--imports] [--json]
 *   atlas api  [dir] [--json]
 *   atlas capabilities [--json]
 */
import * as path from "node:path";

import { AnalysisEngine, createDefaultRegistry, createNodeFileSystem } from "../core";
import type { AnalysisResult } from "../core";
import { formatDependencyReport, formatTechnologyReport } from "../core/report";

export interface CliIo {
    stdout(text: string): void;
    stderr(text: string): void;
}

const USAGE = [
    "Codebase Atlas CLI",
    "",
    "Usage:",
    "  atlas scan [dir] [--json]            Projects and technologies",
    "  atlas deps [dir] [--imports] [--json] Declared package dependencies (and file imports)",
    "  atlas api  [dir] [--json]            API endpoints from OpenAPI and Spring Boot",
    "  atlas capabilities [--json]          What each adapter can do",
    "",
    "Not yet available: atlas graph, atlas runtime.",
].join("\n");

function formatApi(result: AnalysisResult): string {
    const lines = [`API endpoints: ${result.api.endpoints.length}`, ""];

    for (const endpoint of result.api.endpoints) {
        const source = endpoint.source
            ? ` ${endpoint.source.filePath}${endpoint.source.line ? `:${endpoint.source.line}` : ""}`
            : "";

        lines.push(
            `${endpoint.method.padEnd(7)} ${endpoint.path}  [${endpoint.framework}, ${endpoint.confidence}]${source}`,
        );

        for (const note of endpoint.notes ?? []) {
            lines.push(`        note: ${note}`);
        }
    }

    if (result.api.warnings.length > 0) {
        lines.push("", "Warnings:", ...result.api.warnings.map(warning => `- ${warning}`));
    }

    return lines.join("\n");
}

/** Runs the CLI and returns the process exit code. */
export async function runCli(argv: readonly string[], io: CliIo): Promise<number> {
    const flags = new Set(argv.filter(argument => argument.startsWith("--")));
    const positional = argv.filter(argument => !argument.startsWith("--"));
    const [command, directory = "."] = positional;
    const json = flags.has("--json");

    const engine = new AnalysisEngine(createDefaultRegistry());

    if (!command || command === "help" || flags.has("--help")) {
        io.stdout(`${USAGE}\n`);
        return command || flags.has("--help") ? 0 : 1;
    }

    if (command === "capabilities") {
        const capabilities = createDefaultRegistry().describeCapabilities();

        io.stdout(
            json
                ? `${JSON.stringify(capabilities, null, 2)}\n`
                : `${capabilities
                    .map(c => `${c.technology.padEnd(12)} ${c.capability.padEnd(22)} ${c.level}`)
                    .join("\n")}\n`,
        );
        return 0;
    }

    if (!["scan", "deps", "api"].includes(command)) {
        io.stderr(`Unknown command "${command}".\n\n${USAGE}\n`);
        return 1;
    }

    const root = path.resolve(directory);

    const result = await engine.analyze({
        fileSystem: createNodeFileSystem(root),
        workspaceName: path.basename(root),
        include: {
            dependencies: command === "deps" || command === "scan",
            imports: command === "deps" && flags.has("--imports"),
            api: command === "api",
        },
    });

    if (json) {
        io.stdout(`${JSON.stringify(result, null, 2)}\n`);
    } else if (command === "scan") {
        io.stdout(`${formatTechnologyReport(result)}\n`);
    } else if (command === "deps") {
        io.stdout(`${formatDependencyReport(result)}\n`);

        if (flags.has("--imports")) {
            io.stdout(
                `\nFILE IMPORTS (${result.imports.length})\n${result.imports
                    .map(edge => `  ${edge.source} -> ${edge.target}`)
                    .join("\n")}\n`,
            );
        }
    } else {
        io.stdout(`${formatApi(result)}\n`);
    }

    return 0;
}

if (require.main === module) {
    runCli(process.argv.slice(2), {
        stdout: text => process.stdout.write(text),
        stderr: text => process.stderr.write(text),
    }).then(
        code => {
            process.exitCode = code;
        },
        (error: unknown) => {
            process.stderr.write(`atlas: ${error instanceof Error ? error.message : String(error)}\n`);
            process.exitCode = 1;
        },
    );
}
