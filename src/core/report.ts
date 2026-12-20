import type {
    AnalysisResult,
    DetectionStatus,
    NormalizedDependency,
    TechnologyFinding,
} from "./model";

const STATUS_LABEL: Record<DetectionStatus, string> = {
    detected: "detected",
    "strongly-inferred": "strongly inferred",
    "weakly-inferred": "weakly inferred",
    ambiguous: "AMBIGUOUS",
    unsupported: "UNSUPPORTED",
};

/** Findings inferred from file extensions belong to the workspace, not a project. */
function isSourceInferred(finding: TechnologyFinding): boolean {
    return finding.detectedBy.length === 1 && finding.detectedBy[0] === "source-inference";
}

function describeFinding(finding: TechnologyFinding): string[] {
    const first = finding.evidence[0];
    const lines = [
        `    ${finding.name} — ${STATUS_LABEL[finding.status]} (${finding.confidence} confidence)` +
            (first ? `\n        evidence: ${first.detail} in ${first.file}` : ""),
    ];

    if (finding.alternatives?.length) {
        lines.push(`        could be: ${finding.alternatives.join(" or ")}`);
    }

    for (const note of finding.notes ?? []) {
        lines.push(`        note: ${note}`);
    }

    return lines;
}

/** Technologies per project, uncertain and unsupported findings, and capabilities. */
export function formatTechnologyReport(result: AnalysisResult): string {
    const lines = [
        "CODEBASE ATLAS — TECHNOLOGIES",
        "=============================",
        "",
        `Workspace: ${result.workspaceName}`,
        `Files indexed: ${result.filesIndexed}${result.truncated ? " (limit reached)" : ""}`,
        `Projects: ${result.projects.length}`,
        "",
    ];

    const projectRoots = new Set(result.projects.map(project => project.root));

    for (const project of result.projects) {
        lines.push(
            `${project.root === "." ? "(workspace root)" : project.root}  [${project.ecosystem}] ${project.name}` +
                (project.isWorkspaceRoot ? "  — monorepo/multi-module root" : ""),
        );

        const findings = result.technologies.filter(
            finding => finding.projectRoot === project.root && !isSourceInferred(finding),
        );

        if (findings.length === 0) {
            lines.push("    No technologies identified.");
        }

        for (const finding of findings) {
            lines.push(...describeFinding(finding));
        }

        lines.push("");
    }

    const workspaceWide = result.technologies.filter(
        finding => !projectRoots.has(finding.projectRoot) || isSourceInferred(finding),
    );

    if (workspaceWide.length > 0) {
        lines.push("WORKSPACE-WIDE (no project manifest)", "------------------------------------");

        for (const finding of workspaceWide) {
            lines.push(...describeFinding(finding));
        }

        lines.push("");
    }

    lines.push("CAPABILITIES", "------------");

    for (const capability of result.capabilities) {
        lines.push(
            `  ${capability.technology.padEnd(12)} ${capability.capability.padEnd(22)} ${capability.level}` +
                (capability.notes ? ` — ${capability.notes}` : ""),
        );
    }

    appendDiagnostics(lines, result);
    return lines.join("\n");
}

function sortKey(dependency: NormalizedDependency): string {
    return `${dependency.projectRoot}|${dependency.manifest}`;
}

/** Declared package dependencies grouped by project manifest. */
export function formatDependencyReport(result: AnalysisResult): string {
    const lines = [
        "CODEBASE ATLAS — DECLARED PACKAGE DEPENDENCIES",
        "==============================================",
        "",
        "Only dependencies declared in manifests are listed. Atlas does not",
        "compute transitive dependency graphs.",
        "",
        `Dependencies: ${result.dependencies.length}`,
        "",
    ];

    let current = "";

    for (const dependency of [...result.dependencies].sort((a, b) =>
        sortKey(a).localeCompare(sortKey(b)),
    )) {
        if (sortKey(dependency) !== current) {
            current = sortKey(dependency);
            lines.push("", `${dependency.manifest}  [${dependency.ecosystem}]`);
        }

        const version = dependency.versionRequirement ?? "(no version declared)";
        const resolved = dependency.resolvedVersion ? ` → ${dependency.resolvedVersion}` : "";
        const scope = dependency.scope === "transitive" ? " [indirect]" : "";

        lines.push(`  ${dependency.name} ${version}${resolved}  (${dependency.type})${scope}`);
    }

    if (result.dependencies.length === 0) {
        lines.push("No package manifests with dependencies were found.");
    }

    appendDiagnostics(lines, result);
    return lines.join("\n");
}

function appendDiagnostics(lines: string[], result: AnalysisResult): void {
    const failed = result.runs.filter(run => run.status === "failed");

    if (result.warnings.length > 0 || failed.length > 0 || result.cancelled) {
        lines.push("", "WARNINGS", "--------");

        if (result.cancelled) {
            lines.push("- The analysis was cancelled; results are partial.");
        }

        for (const warning of result.warnings) {
            lines.push(`- ${warning.message}`);
        }
    }
}
