import type { AnalysisContext, DependencyAnalyzer, DependencyOutput } from "../contracts";
import type { DetectedProject } from "../model";
import { parseGoMod } from "../parsers/manifests";

export const goDependencyAnalyzer: DependencyAnalyzer = {
    id: "go-dependencies",
    displayName: "Go modules (go.mod)",
    ecosystem: "go",
    capabilities: [
        {
            technology: "go",
            capability: "declared-dependencies",
            level: "experimental",
            notes: "Requirements recorded in go.mod, including entries go.mod marks as indirect.",
        },
    ],

    supports: (project: DetectedProject) => project.ecosystem === "go",

    async analyze(context: AnalysisContext, project: DetectedProject): Promise<DependencyOutput> {
        const manifest = project.manifests[0];
        const text = await context.files.readText(manifest);

        if (text === undefined) {
            return {
                dependencies: [],
                warnings: [{
                    code: "manifest-unreadable",
                    message: `${manifest} could not be read.`,
                    adapterId: this.id,
                    file: manifest,
                }],
            };
        }

        return {
            dependencies: parseGoMod(text).requirements.map(requirement => ({
                name: requirement.module,
                ecosystem: "go" as const,
                versionRequirement: requirement.version,
                // go.mod versions are the exact versions the build selects.
                resolvedVersion: requirement.version,
                type: "runtime" as const,
                // go.mod itself records which requirements are indirect.
                scope: requirement.indirect ? ("transitive" as const) : ("direct" as const),
                manifest,
                projectRoot: project.root,
                confidence: "high" as const,
                analyzer: this.id,
            })),
            warnings: [],
        };
    },
};
