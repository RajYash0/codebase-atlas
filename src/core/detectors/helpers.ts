import * as path from "node:path";

import type {
    DetectedProject,
    Ecosystem,
    Evidence,
    TechnologyFinding,
} from "../model";

export function createFinding(
    detectorId: string,
    input: Omit<TechnologyFinding, "detectedBy" | "evidence"> & {
        evidence: Evidence[];
    },
): TechnologyFinding {
    return { ...input, detectedBy: [detectorId] };
}

export function createProject(
    ecosystem: Ecosystem,
    root: string,
    name: string,
    manifests: string[],
    isWorkspaceRoot = false,
): DetectedProject {
    return {
        id: `${ecosystem}:${root}`,
        ecosystem,
        root,
        name,
        manifests,
        ...(isWorkspaceRoot ? { isWorkspaceRoot } : {}),
    };
}

/** A readable name for a project directory. */
export function directoryLabel(root: string, workspaceName: string): string {
    return root === "." ? workspaceName : path.posix.basename(root);
}
