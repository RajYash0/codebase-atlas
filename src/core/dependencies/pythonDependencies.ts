import type { AnalysisContext, DependencyAnalyzer, DependencyOutput } from "../contracts";
import type { DependencyType, DetectedProject, NormalizedDependency } from "../model";
import { readPythonRequirements } from "../detectors/pythonSupport";

const GROUP_TYPE: Record<"runtime" | "dev" | "optional", DependencyType> = {
    runtime: "runtime",
    dev: "dev",
    optional: "optional",
};

export const pythonDependencyAnalyzer: DependencyAnalyzer = {
    id: "python-dependencies",
    displayName: "Python requirements.txt and pyproject.toml",
    ecosystem: "python",
    capabilities: [
        {
            technology: "python",
            capability: "declared-dependencies",
            level: "experimental",
            notes: "requirements*.txt, PEP 621 and Poetry tables. Pipfile and setup.py are not read.",
        },
    ],

    supports: (project: DetectedProject) => project.ecosystem === "python",

    async analyze(context: AnalysisContext, project: DetectedProject): Promise<DependencyOutput> {
        const { requirements, skipped, unreadable } = await readPythonRequirements(
            context.files,
            project.manifests,
        );

        const warnings: DependencyOutput["warnings"] = unreadable.map(file => ({
            code: "manifest-unreadable",
            message: `${file} could not be read.`,
            adapterId: this.id,
            file,
        }));

        if (skipped > 0) {
            warnings.push({
                code: "requirements-skipped",
                message: `${skipped} requirement line(s) in ${project.root} were skipped (options, URLs or paths).`,
                adapterId: this.id,
            });
        }

        const dependencies: NormalizedDependency[] = requirements.map(item => {
            const pin = item.requirement ? /^==\s*([\w.!+-]+)$/.exec(item.requirement) : null;

            return {
                name: item.name,
                ecosystem: "python" as const,
                ...(item.requirement ? { versionRequirement: item.requirement } : {}),
                ...(pin ? { resolvedVersion: pin[1] } : {}),
                type: GROUP_TYPE[item.group],
                scope: "direct" as const,
                manifest: item.manifest,
                projectRoot: project.root,
                confidence: "high" as const,
                analyzer: this.id,
            };
        });

        return { dependencies, warnings };
    },
};
