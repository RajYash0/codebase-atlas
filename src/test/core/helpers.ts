import * as path from "node:path";

import { AnalysisEngine, createDefaultRegistry, createNodeFileSystem } from "../../core";
import type { AnalysisResult, AnalyzeOptions } from "../../core";

/** Compiled tests live in out/test/core, fixtures stay in src/test/fixtures. */
export function fixturePath(name: string): string {
    return path.resolve(__dirname, "../../../src/test/fixtures/universal", name);
}

export async function analyzeFixture(
    name: string,
    include: AnalyzeOptions["include"] = { dependencies: true, imports: true, api: true },
): Promise<AnalysisResult> {
    return new AnalysisEngine(createDefaultRegistry()).analyze({
        fileSystem: createNodeFileSystem(fixturePath(name)),
        workspaceName: name,
        include,
    });
}

/** Strips values that change on every run so results can be compared. */
export function stable(result: AnalysisResult): unknown {
    return JSON.parse(
        JSON.stringify({
            ...result,
            generatedAt: 0,
            api: { ...result.api, discoveredAt: 0 },
            runs: result.runs.map(run => ({ ...run, durationMs: 0 })),
        }),
    );
}
