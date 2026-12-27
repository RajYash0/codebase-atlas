/**
 * Pure model behind the Architecture Graph.
 *
 * Turns the flat list of file-level import edges (plus the projects the
 * universal engine detected) into everything the webview needs: grouped
 * nodes, circular-dependency detection, hubs and a few headline numbers.
 *
 * This module must not import "vscode" so it can be unit tested in plain
 * Node.
 */

export interface GraphEdgeInput {
    source: string;
    target: string;
    type: string;
}

export interface GraphProjectInput {
    id: string;
    name: string;
    ecosystem: string;
    /** Workspace-relative directory; "." for the workspace root. */
    root: string;
}

export interface GraphNode {
    id: string;
    label: string;
    /** Directory of the file, workspace-relative ("" for the root). */
    dir: string;
    ext: string;
    /** Id of the owning project group. */
    group: string;
    /** Id of the owning folder group. */
    folder: string;
    inDegree: number;
    outDegree: number;
    inCycle: boolean;
}

export interface GraphEdge {
    source: string;
    target: string;
    type: string;
    inCycle: boolean;
}

export interface GraphGroup {
    id: string;
    name: string;
    ecosystem: string;
    /** Project root or folder path, workspace-relative. */
    root: string;
    color: string;
    nodeCount: number;
}

export interface GraphHub {
    id: string;
    label: string;
    dependents: number;
}

export interface GraphStats {
    nodes: number;
    edges: number;
    projects: number;
    /** Number of circular-dependency groups (strongly connected components). */
    cycles: number;
    /** Files that take part in at least one cycle. */
    cyclicFiles: number;
    /** Longest chain of files that import each other, cycles counted once. */
    longestChain: number;
    /** Files nobody imports (typically entry points). */
    entryPoints: number;
    hubs: GraphHub[];
}

export interface GraphModel {
    workspaceName: string;
    nodes: GraphNode[];
    edges: GraphEdge[];
    groups: {
        project: GraphGroup[];
        folder: GraphGroup[];
    };
    /** Node ids of every circular-dependency group. */
    cycles: string[][];
    stats: GraphStats;
}

const ECOSYSTEM_HUE: Record<string, number> = {
    node: 199,
    java: 258,
    python: 45,
    go: 172,
    rust: 18,
    dotnet: 300,
    php: 228,
    ruby: 350,
    unknown: 215
};

const ECOSYSTEM_EXTENSIONS: Record<string, string[]> = {
    node: ['js', 'jsx', 'mjs', 'cjs', 'ts', 'tsx', 'mts', 'cts', 'vue', 'svelte'],
    java: ['java', 'kt', 'kts', 'scala'],
    python: ['py'],
    go: ['go'],
    rust: ['rs'],
    dotnet: ['cs', 'fs', 'vb'],
    php: ['php'],
    ruby: ['rb']
};

const WORKSPACE_GROUP_ID = 'project:(workspace)';

export function normalizePath(value: string): string {
    return value.replace(/\\/g, '/').replace(/^\.\//, '');
}

function splitPath(filePath: string): { dir: string; base: string; ext: string } {
    const slash = filePath.lastIndexOf('/');
    const dir = slash >= 0 ? filePath.slice(0, slash) : '';
    const base = slash >= 0 ? filePath.slice(slash + 1) : filePath;
    const dot = base.lastIndexOf('.');
    const ext = dot > 0 ? base.slice(dot + 1).toLowerCase() : '';

    return { dir, base, ext };
}

function hashString(value: string): number {
    let hash = 5381;

    for (let i = 0; i < value.length; i++) {
        hash = ((hash << 5) + hash + value.charCodeAt(i)) | 0;
    }

    return Math.abs(hash);
}

function hsl(hue: number): string {
    return `hsl(${((hue % 360) + 360) % 360} 78% 62%)`;
}

function isInside(filePath: string, root: string): boolean {
    return root === '.' || root === '' ||
        filePath === root ||
        filePath.startsWith(root + '/');
}

/**
 * Picks the project that owns a file: the deepest project root that contains
 * it, preferring a project whose ecosystem matches the file extension when
 * several projects share a root.
 */
function findProject(
    filePath: string,
    ext: string,
    projects: GraphProjectInput[]
): GraphProjectInput | undefined {
    let bestLength = -1;
    let candidates: GraphProjectInput[] = [];

    for (const project of projects) {
        const root = normalizePath(project.root);

        if (!isInside(filePath, root)) {
            continue;
        }

        const length = root === '.' || root === '' ? 0 : root.length;

        if (length > bestLength) {
            bestLength = length;
            candidates = [project];
        } else if (length === bestLength) {
            candidates.push(project);
        }
    }

    if (candidates.length === 0) {
        return undefined;
    }

    return candidates.find(project =>
        ECOSYSTEM_EXTENSIONS[project.ecosystem]?.includes(ext)
    ) ?? candidates[0];
}

interface SccResult {
    components: number[][];
    componentOf: Int32Array;
}

/**
 * Iterative Tarjan's algorithm. Components are returned in reverse
 * topological order (a component appears after everything it depends on).
 */
function stronglyConnectedComponents(
    count: number,
    adjacency: number[][]
): SccResult {
    const index = new Int32Array(count).fill(-1);
    const lowLink = new Int32Array(count);
    const onStack = new Uint8Array(count);
    const componentOf = new Int32Array(count).fill(-1);
    const components: number[][] = [];
    const stack: number[] = [];
    let counter = 0;

    for (let root = 0; root < count; root++) {
        if (index[root] !== -1) {
            continue;
        }

        const work: Array<{ node: number; next: number }> = [
            { node: root, next: 0 }
        ];

        index[root] = lowLink[root] = counter++;
        stack.push(root);
        onStack[root] = 1;

        while (work.length > 0) {
            const frame = work[work.length - 1];
            const neighbours = adjacency[frame.node];

            if (frame.next < neighbours.length) {
                const next = neighbours[frame.next++];

                if (index[next] === -1) {
                    index[next] = lowLink[next] = counter++;
                    stack.push(next);
                    onStack[next] = 1;
                    work.push({ node: next, next: 0 });
                } else if (onStack[next]) {
                    lowLink[frame.node] = Math.min(
                        lowLink[frame.node],
                        index[next]
                    );
                }

                continue;
            }

            if (lowLink[frame.node] === index[frame.node]) {
                const component: number[] = [];
                let member: number;

                do {
                    member = stack.pop() as number;
                    onStack[member] = 0;
                    componentOf[member] = components.length;
                    component.push(member);
                } while (member !== frame.node);

                components.push(component);
            }

            work.pop();

            if (work.length > 0) {
                const parent = work[work.length - 1].node;
                lowLink[parent] = Math.min(
                    lowLink[parent],
                    lowLink[frame.node]
                );
            }
        }
    }

    return { components, componentOf };
}

function folderName(dir: string): string {
    if (!dir) {
        return '(root)';
    }

    const parts = dir.split('/');

    return parts.slice(-2).join('/');
}

export function buildGraphModel(
    edgeInputs: GraphEdgeInput[],
    projects: GraphProjectInput[],
    workspaceName: string
): GraphModel {
    // ---- Nodes and de-duplicated edges --------------------------------
    const nodeIndex = new Map<string, number>();
    const nodePaths: string[] = [];
    const edgeKeys = new Set<string>();
    const rawEdges: Array<{ s: number; t: number; type: string }> = [];

    const indexOf = (rawPath: string): number => {
        const filePath = normalizePath(rawPath);
        let found = nodeIndex.get(filePath);

        if (found === undefined) {
            found = nodePaths.length;
            nodeIndex.set(filePath, found);
            nodePaths.push(filePath);
        }

        return found;
    };

    for (const edge of edgeInputs) {
        const s = indexOf(edge.source);
        const t = indexOf(edge.target);

        // A file importing itself carries no architectural information.
        if (s === t) {
            continue;
        }

        const key = `${s}>${t}`;

        if (edgeKeys.has(key)) {
            continue;
        }

        edgeKeys.add(key);
        rawEdges.push({ s, t, type: edge.type });
    }

    const count = nodePaths.length;
    const outgoing: number[][] = Array.from({ length: count }, () => []);
    const incoming: number[][] = Array.from({ length: count }, () => []);

    for (const edge of rawEdges) {
        outgoing[edge.s].push(edge.t);
        incoming[edge.t].push(edge.s);
    }

    // ---- Cycles ---------------------------------------------------------
    const { components, componentOf } = stronglyConnectedComponents(
        count,
        outgoing
    );

    const cycleComponents = components.filter(component => component.length > 1);
    const inCycle = new Uint8Array(count);

    for (const component of cycleComponents) {
        for (const member of component) {
            inCycle[member] = 1;
        }
    }

    // ---- Longest chain over the condensation DAG ------------------------
    const depth = new Int32Array(components.length);
    let longestChain = 0;

    // Tarjan emits dependencies first, so depths are final when we use them.
    components.forEach((component, componentIndex) => {
        let best = 0;

        for (const member of component) {
            for (const next of outgoing[member]) {
                const other = componentOf[next];

                if (other !== componentIndex) {
                    best = Math.max(best, depth[other]);
                }
            }
        }

        depth[componentIndex] = best + 1;
        longestChain = Math.max(longestChain, depth[componentIndex]);
    });

    // ---- Groups ---------------------------------------------------------
    interface GroupDraft {
        id: string;
        name: string;
        ecosystem: string;
        root: string;
        count: number;
    }

    const projectDrafts = new Map<string, GroupDraft>();
    const folderDrafts = new Map<string, GroupDraft>();
    const nodeGroup: string[] = [];
    const nodeFolder: string[] = [];

    nodePaths.forEach(filePath => {
        const { dir, ext } = splitPath(filePath);
        const project = findProject(filePath, ext, projects);

        let projectId: string;
        let ecosystem: string;

        if (project) {
            projectId = `project:${project.id}`;
            ecosystem = project.ecosystem;

            if (!projectDrafts.has(projectId)) {
                projectDrafts.set(projectId, {
                    id: projectId,
                    name: project.name || project.root,
                    ecosystem,
                    root: normalizePath(project.root),
                    count: 0
                });
            }
        } else {
            // No detected project owns this file: fall back to its top-level
            // directory so the graph still groups sensibly.
            const top = filePath.includes('/') ? filePath.split('/')[0] : '';
            projectId = top ? `project:dir:${top}` : WORKSPACE_GROUP_ID;
            ecosystem = 'unknown';

            if (!projectDrafts.has(projectId)) {
                projectDrafts.set(projectId, {
                    id: projectId,
                    name: top || '(workspace)',
                    ecosystem,
                    root: top || '.',
                    count: 0
                });
            }
        }

        (projectDrafts.get(projectId) as GroupDraft).count++;
        nodeGroup.push(projectId);

        const folderId = `folder:${projectId}:${dir}`;

        if (!folderDrafts.has(folderId)) {
            folderDrafts.set(folderId, {
                id: folderId,
                name: folderName(dir),
                ecosystem,
                root: dir || '.',
                count: 0
            });
        }

        (folderDrafts.get(folderId) as GroupDraft).count++;
        nodeFolder.push(folderId);
    });

    // Colours: ecosystem decides the hue, siblings shift it so that two Node
    // projects in one monorepo remain distinguishable.
    const seenPerEcosystem = new Map<string, number>();
    const projectGroups: GraphGroup[] = [...projectDrafts.values()]
        .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
        .map(draft => {
            const seen = seenPerEcosystem.get(draft.ecosystem) ?? 0;
            seenPerEcosystem.set(draft.ecosystem, seen + 1);

            const baseHue = ECOSYSTEM_HUE[draft.ecosystem] ?? ECOSYSTEM_HUE.unknown;

            return {
                ...draft,
                nodeCount: draft.count,
                color: hsl(baseHue + seen * 34)
            };
        });

    const folderGroups: GraphGroup[] = [...folderDrafts.values()]
        .sort((a, b) => a.root.localeCompare(b.root))
        .map(draft => ({
            ...draft,
            nodeCount: draft.count,
            color: hsl(hashString(draft.id) % 360)
        }));

    // ---- Final nodes and edges -----------------------------------------
    const nodes: GraphNode[] = nodePaths.map((filePath, i) => {
        const { dir, base, ext } = splitPath(filePath);

        return {
            id: filePath,
            label: base,
            dir,
            ext,
            group: nodeGroup[i],
            folder: nodeFolder[i],
            inDegree: incoming[i].length,
            outDegree: outgoing[i].length,
            inCycle: inCycle[i] === 1
        };
    });

    const edges: GraphEdge[] = rawEdges.map(edge => ({
        source: nodePaths[edge.s],
        target: nodePaths[edge.t],
        type: edge.type,
        inCycle:
            componentOf[edge.s] === componentOf[edge.t] &&
            components[componentOf[edge.s]].length > 1
    }));

    const hubs: GraphHub[] = nodes
        .filter(node => node.inDegree > 0)
        .sort((a, b) =>
            b.inDegree - a.inDegree || a.label.localeCompare(b.label)
        )
        .slice(0, 5)
        .map(node => ({
            id: node.id,
            label: node.label,
            dependents: node.inDegree
        }));

    return {
        workspaceName,
        nodes,
        edges,
        groups: { project: projectGroups, folder: folderGroups },
        cycles: cycleComponents.map(component =>
            component.map(member => nodePaths[member]).sort()
        ),
        stats: {
            nodes: nodes.length,
            edges: edges.length,
            projects: projectGroups.length,
            cycles: cycleComponents.length,
            cyclicFiles: nodes.filter(node => node.inCycle).length,
            longestChain,
            entryPoints: nodes.filter(node => node.inDegree === 0).length,
            hubs
        }
    };
}
