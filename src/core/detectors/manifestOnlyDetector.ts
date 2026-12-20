import { dirname } from "../fileIndex";
import type { AnalysisContext, DetectionOutput, ProjectDetector } from "../contracts";
import type { DetectedProject, Ecosystem, TechnologyFinding } from "../model";
import { createFinding, createProject, directoryLabel } from "./helpers";

interface ManifestRule {
    technology: string;
    name: string;
    ecosystem: Ecosystem;
    matches: (fileName: string) => boolean;
    manifestLabel: string;
}

const RULES: readonly ManifestRule[] = [
    { technology: "go", name: "Go", ecosystem: "go", matches: n => n === "go.mod", manifestLabel: "go.mod" },
    { technology: "rust", name: "Rust", ecosystem: "rust", matches: n => n === "cargo.toml", manifestLabel: "Cargo.toml" },
    { technology: "csharp", name: "C#", ecosystem: "dotnet", matches: n => n.endsWith(".csproj"), manifestLabel: ".csproj" },
    { technology: "php", name: "PHP", ecosystem: "php", matches: n => n === "composer.json", manifestLabel: "composer.json" },
    { technology: "ruby", name: "Ruby", ecosystem: "ruby", matches: n => n === "gemfile", manifestLabel: "Gemfile" },
];

/**
 * Recognizes ecosystems from a single authoritative manifest. These
 * technologies are reported as detection-only: Atlas knows the project
 * exists and where, but does not analyze it deeper.
 */
export const manifestOnlyDetector: ProjectDetector = {
    id: "manifest-detector",
    displayName: "Go, Rust, C#, PHP and Ruby manifests",
    capabilities: RULES.map(rule => ({
        technology: rule.technology,
        capability: "detection" as const,
        level: "detection-only" as const,
        notes: `Recognized from ${rule.manifestLabel}; no deeper analysis.`,
    })),

    async detect(context: AnalysisContext): Promise<DetectionOutput> {
        const projects: DetectedProject[] = [];
        const technologies: TechnologyFinding[] = [];
        const seen = new Set<string>();

        for (const file of context.files.paths) {
            const fileName = (file.split("/").pop() ?? file).toLowerCase();
            const rule = RULES.find(candidate => candidate.matches(fileName));

            if (!rule) {
                continue;
            }

            const root = dirname(file);
            const key = `${rule.technology}:${root}`;

            if (seen.has(key)) {
                continue;
            }

            seen.add(key);

            projects.push(
                createProject(rule.ecosystem, root, directoryLabel(root, context.workspaceName), [file]),
            );

            technologies.push(
                createFinding(this.id, {
                    id: rule.technology,
                    name: rule.name,
                    kind: "language",
                    status: "detected",
                    confidence: "high",
                    projectRoot: root,
                    evidence: [{ kind: "manifest", file, detail: rule.manifestLabel }],
                }),
            );
        }

        return { projects, technologies, warnings: [] };
    },
};
