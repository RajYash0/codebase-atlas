import * as path from "node:path";

import type { AnalysisContext, ImportAnalyzer, ImportOutput } from "../contracts";
import type { ImportEdge } from "../model";
import { indexSourceFiles } from "./importHelpers";

const JAVA_IMPORT = /^\s*import\s+(?:static\s+)?([\w.]+(?:\.\*)?)\s*;/gm;

export const javaImportAnalyzer: ImportAnalyzer = {
    id: "java-imports",
    displayName: "Java imports",
    capabilities: [
        {
            technology: "java",
            capability: "import-graph",
            level: "supported",
            notes: "Resolves single-class imports to files in the workspace; wildcard imports are skipped.",
        },
    ],

    async analyze(context: AnalysisContext): Promise<ImportOutput> {
        const fileMap = indexSourceFiles(context.files);
        const javaFiles = [...fileMap].filter(([lower]) => path.posix.extname(lower) === ".java");

        // Index by class file name so each import is a lookup, not a scan.
        const byClass = new Map<string, Array<[string, string]>>();

        for (const entry of javaFiles) {
            const className = path.posix.basename(entry[0]);
            byClass.set(className, [...(byClass.get(className) ?? []), entry]);
        }

        const edges = new Map<string, ImportEdge>();

        for (const [normalizedSource, sourcePath] of javaFiles) {
            if (context.signal.aborted) {
                break;
            }

            const content = await context.files.readText(sourcePath);

            if (content === undefined) {
                continue;
            }

            for (const match of content.matchAll(JAVA_IMPORT)) {
                const importedName = match[1];

                // A wildcard import does not identify one class.
                if (importedName.endsWith(".*")) {
                    continue;
                }

                const className = importedName.split(".").pop();

                if (!className) {
                    continue;
                }

                const candidates = (byClass.get(`${className.toLowerCase()}.java`) ?? []).filter(
                    ([normalizedTarget]) => normalizedTarget !== normalizedSource,
                );

                // Prefer the file whose directory matches the package; fall back
                // to a class-name match, which is how earlier versions behaved.
                const packagePath = `/${importedName.split(".").join("/").toLowerCase()}.java`;
                const exact = candidates.find(([target]) => `/${target}`.endsWith(packagePath));
                const chosen = exact ?? candidates[0];

                if (chosen) {
                    edges.set(`${sourcePath}|${chosen[1]}`, {
                        source: sourcePath,
                        target: chosen[1],
                        type: "java-import",
                        confidence: exact ? "high" : "medium",
                        analyzer: this.id,
                    });
                }
            }
        }

        return { edges: [...edges.values()], warnings: [] };
    },
};
