import { analyzeWorkspace } from './integration/analysis';

/**
 * File-level dependency edge consumed by the architecture graph.
 * This shape is unchanged since v0.0.3.
 */
export interface Dependency {
    source: string;
    target: string;
    type: 'javascript-import' | 'java-import';
}

/**
 * Local import relationships between workspace source files.
 *
 * Since v0.0.7 the analysis runs in the universal core (src/core/imports);
 * this function keeps the original signature for the graph and commands.
 */
export async function analyzeDependencies(): Promise<Dependency[]> {
    const result = await analyzeWorkspace({
        include: { dependencies: false, imports: true, api: false }
    });

    return (result?.imports ?? []).map(({ source, target, type }) => ({
        source,
        target,
        type
    }));
}
