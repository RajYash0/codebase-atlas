import type { AnalysisContext, DependencyAnalyzer, DependencyOutput } from "../contracts";
import type { DependencyType, DetectedProject, NormalizedDependency } from "../model";
import { parsePom } from "../parsers/manifests";

function mapScope(scope: string | undefined, optional: boolean): DependencyType {
    if (optional) {
        return "optional";
    }

    switch (scope) {
        case "test":
            return "test";
        case "provided":
        case "system":
            return "build";
        case undefined:
        case "compile":
        case "runtime":
            return "runtime";
        default:
            return "unknown";
    }
}

export const mavenDependencyAnalyzer: DependencyAnalyzer = {
    id: "maven-dependencies",
    displayName: "Maven pom.xml dependencies",
    ecosystem: "java",
    capabilities: [
        {
            technology: "maven",
            capability: "declared-dependencies",
            level: "supported",
            notes: "Direct dependencies declared in pom.xml; versions managed by a parent or BOM are reported without a version.",
        },
    ],

    supports: (project: DetectedProject) =>
        project.ecosystem === "java" && project.manifests.some(file => file.endsWith("pom.xml")),

    async analyze(context: AnalysisContext, project: DetectedProject): Promise<DependencyOutput> {
        const manifest = project.manifests.find(file => file.endsWith("pom.xml")) ?? project.manifests[0];
        const text = await context.files.readText(manifest);
        const pom = text === undefined ? undefined : parsePom(text);

        if (!pom) {
            return {
                dependencies: [],
                warnings: [{
                    code: "manifest-invalid",
                    message: `${manifest} could not be read as a Maven project; its dependencies were not analyzed.`,
                    adapterId: this.id,
                    file: manifest,
                }],
            };
        }

        const dependencies: NormalizedDependency[] = pom.dependencies.map(dep => {
            const notes: string[] = [];
            let requirement = dep.version;

            const property = requirement ? /^\$\{([^}]+)\}$/.exec(requirement) : null;

            if (property) {
                const resolved = pom.properties[property[1]];

                if (resolved !== undefined) {
                    requirement = resolved;
                } else {
                    notes.push(`Version property ${property[1]} is defined outside this pom and was not resolved.`);
                }
            }

            if (!requirement) {
                notes.push("No version declared; it is managed by a parent pom or BOM.");
            }

            return {
                name: `${dep.groupId}:${dep.artifactId}`,
                ecosystem: "java" as const,
                ...(requirement ? { versionRequirement: requirement } : {}),
                type: mapScope(dep.scope, dep.optional),
                scope: "direct" as const,
                manifest,
                projectRoot: project.root,
                confidence: notes.length > 0 ? ("medium" as const) : ("high" as const),
                ...(notes.length > 0 ? { notes } : {}),
                analyzer: this.id,
            };
        });

        return { dependencies, warnings: [] };
    },
};
