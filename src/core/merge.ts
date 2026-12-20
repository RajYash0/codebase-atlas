import type {
    DetectedProject,
    DetectionStatus,
    Evidence,
    NormalizedDependency,
    TechnologyFinding,
} from "./model";

/** Higher wins when several adapters report the same technology. */
const STATUS_RANK: Record<DetectionStatus, number> = {
    detected: 4,
    "strongly-inferred": 3,
    ambiguous: 2,
    "weakly-inferred": 1,
    unsupported: 0,
};

const CONFIDENCE_RANK = { high: 2, medium: 1, low: 0 } as const;

function unionEvidence(a: Evidence[], b: Evidence[]): Evidence[] {
    const seen = new Set<string>();
    const result: Evidence[] = [];

    for (const item of [...a, ...b]) {
        const key = `${item.kind}|${item.file}|${item.detail}|${item.line ?? ""}`;

        if (!seen.has(key)) {
            seen.add(key);
            result.push(item);
        }
    }

    return result;
}

function unionStrings(a: string[] | undefined, b: string[] | undefined): string[] | undefined {
    const merged = [...new Set([...(a ?? []), ...(b ?? [])])];
    return merged.length > 0 ? merged : undefined;
}

/**
 * Merges findings about the same technology in the same project. The
 * strongest status and confidence win; evidence, notes and provenance are
 * combined so nothing an adapter observed is lost.
 */
export function mergeTechnologies(findings: readonly TechnologyFinding[]): TechnologyFinding[] {
    const merged = new Map<string, TechnologyFinding>();

    for (const finding of findings) {
        const key = `${finding.id}@${finding.projectRoot}`;
        const existing = merged.get(key);

        if (!existing) {
            merged.set(key, { ...finding, evidence: [...finding.evidence] });
            continue;
        }

        const stronger = STATUS_RANK[finding.status] > STATUS_RANK[existing.status];

        merged.set(key, {
            ...existing,
            status: stronger ? finding.status : existing.status,
            confidence:
                CONFIDENCE_RANK[finding.confidence] > CONFIDENCE_RANK[existing.confidence]
                    ? finding.confidence
                    : existing.confidence,
            evidence: unionEvidence(existing.evidence, finding.evidence),
            detectedBy: [...new Set([...existing.detectedBy, ...finding.detectedBy])].sort(),
            alternatives: unionStrings(existing.alternatives, finding.alternatives),
            notes: unionStrings(existing.notes, finding.notes),
        });
    }

    return [...merged.values()]
        .map(finding => {
            const copy = { ...finding };

            if (copy.alternatives === undefined) {
                delete copy.alternatives;
            }

            if (copy.notes === undefined) {
                delete copy.notes;
            }

            return copy;
        })
        .sort(
            (a, b) =>
                a.projectRoot.localeCompare(b.projectRoot) ||
                a.name.localeCompare(b.name) ||
                a.id.localeCompare(b.id),
        );
}

/** Projects with the same id are one project; manifests are combined. */
export function mergeProjects(projects: readonly DetectedProject[]): DetectedProject[] {
    const merged = new Map<string, DetectedProject>();

    for (const project of projects) {
        const existing = merged.get(project.id);

        merged.set(
            project.id,
            existing
                ? {
                    ...existing,
                    manifests: [...new Set([...existing.manifests, ...project.manifests])].sort(),
                    isWorkspaceRoot: existing.isWorkspaceRoot || project.isWorkspaceRoot || undefined,
                }
                : { ...project },
        );
    }

    return [...merged.values()]
        .map(project => {
            if (project.isWorkspaceRoot === undefined) {
                const copy = { ...project };
                delete copy.isWorkspaceRoot;
                return copy;
            }

            return project;
        })
        .sort((a, b) => a.root.localeCompare(b.root) || a.ecosystem.localeCompare(b.ecosystem));
}

/**
 * Removes repeated declarations of the same dependency. When two records
 * describe the same package, the one with a resolved version is kept.
 */
export function mergeDependencies(
    dependencies: readonly NormalizedDependency[],
): NormalizedDependency[] {
    const merged = new Map<string, NormalizedDependency>();

    for (const dependency of dependencies) {
        const key = [
            dependency.ecosystem,
            dependency.projectRoot,
            dependency.name,
            dependency.type,
            dependency.scope,
            dependency.manifest,
        ].join("|");

        const existing = merged.get(key);

        if (!existing || (!existing.resolvedVersion && dependency.resolvedVersion)) {
            merged.set(key, dependency);
        }
    }

    return [...merged.values()].sort(
        (a, b) =>
            a.projectRoot.localeCompare(b.projectRoot) ||
            a.ecosystem.localeCompare(b.ecosystem) ||
            a.type.localeCompare(b.type) ||
            a.name.localeCompare(b.name),
    );
}
