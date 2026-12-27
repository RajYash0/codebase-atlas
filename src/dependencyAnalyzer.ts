import { analyzeWorkspace } from './integration/analysis';
import type { GraphProjectInput } from './graph/graphModel';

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

/** Import edges plus the projects the universal engine detected. */
export interface ArchitectureAnalysis {
    dependencies: Dependency[];
    projects: GraphProjectInput[];
    workspaceName: string;
}

/**
 * Everything the architecture graph needs. Unlike analyzeDependencies() it
 * also returns the detected projects so files can be grouped by project
 * instead of by hard-coded folder names.
 */
export async function analyzeArchitecture(): Promise<ArchitectureAnalysis> {
    const result = await analyzeWorkspace({
        include: { dependencies: false, imports: true, api: false }
    });

    return {
        workspaceName: result?.workspaceName ?? 'workspace',
        projects: (result?.projects ?? []).map(project => ({
            id: project.id,
            name: project.name,
            ecosystem: project.ecosystem,
            root: project.root
        })),
        dependencies: (result?.imports ?? []).map(({ source, target, type }) => ({
            source,
            target,
            type
        }))
    };
}
