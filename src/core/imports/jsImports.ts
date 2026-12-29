import * as path from "node:path";

import type { AnalysisContext, ImportAnalyzer, ImportOutput } from "../contracts";
import type { ImportEdge } from "../model";
import { SOURCE_EXTENSIONS, indexSourceFiles } from "./importHelpers";

const IMPORT_PATTERN =
    /(?:\bimport\s+(?:[^'"]*?\s+from\s+)?|\bexport\s+[^'"]*?\s+from\s+|\bimport\s*\()\s*['"]([^'"]+)['"]/g;

const JS_EXTENSIONS = new Set([".js", ".jsx", ".ts", ".tsx"]);

/**
 * TypeScript projects using Node ES modules write "./a.js" for a file that is
 * "a.ts" on disk. These are tried only after the exact path.
 */
function typeScriptSources(file: string): string[] {
    if (file.endsWith(".js")) {
        const stem = file.slice(0, -3);
        return [`${stem}.ts`, `${stem}.tsx`];
    }

    return file.endsWith(".jsx") ? [`${file.slice(0, -4)}.tsx`] : [];
}

export const jsImportAnalyzer: ImportAnalyzer = {
    id: "js-imports",
    displayName: "JavaScript / TypeScript relative imports",
    capabilities: [
        {
            technology: "javascript",
            capability: "import-graph",
            level: "supported",
            notes: "Relative imports only; package imports and path aliases are not resolved.",
        },
        {
            technology: "typescript",
            capability: "import-graph",
            level: "supported",
            notes: "Relative imports only; package imports and path aliases are not resolved.",
        },
    ],

    async analyze(context: AnalysisContext): Promise<ImportOutput> {
        const fileMap = indexSourceFiles(context.files);
        const edges = new Map<string, ImportEdge>();

        for (const [normalizedSource, sourcePath] of fileMap) {
            if (context.signal.aborted) {
                break;
            }

            if (!JS_EXTENSIONS.has(path.posix.extname(normalizedSource))) {
                continue;
            }

            const content = await context.files.readText(sourcePath);

            if (content === undefined) {
                continue;
            }

            for (const match of content.matchAll(IMPORT_PATTERN)) {
                const importPath = match[1];

                // Relative imports only for now.
                if (!importPath.startsWith(".")) {
                    continue;
                }

                const resolvedBase = path.posix.normalize(
                    path.posix.join(path.posix.dirname(normalizedSource), importPath),
                );

                const candidates = [
                    resolvedBase,
                    ...typeScriptSources(resolvedBase),
                    ...SOURCE_EXTENSIONS.map(extension => `${resolvedBase}${extension}`),
                    ...SOURCE_EXTENSIONS.map(extension => `${resolvedBase}/index${extension}`),
                ];

                for (const candidate of candidates) {
                    const target = fileMap.get(candidate.toLowerCase());

                    if (target && candidate.toLowerCase() !== normalizedSource) {
                        edges.set(`${sourcePath}|${target}`, {
                            source: sourcePath,
                            target,
                            type: "javascript-import",
                            confidence: "high",
                            analyzer: this.id,
                        });
                        break;
                    }
                }
            }
        }

        return { edges: [...edges.values()], warnings: [] };
    },
};
