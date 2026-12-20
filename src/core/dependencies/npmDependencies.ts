import { joinRoot } from "../fileIndex";
import type { AnalysisContext, DependencyAnalyzer, DependencyOutput } from "../contracts";
import type { DependencyType, DetectedProject, NormalizedDependency } from "../model";
import { parsePackageJson, parsePackageLockVersions } from "../parsers/manifests";

export const npmDependencyAnalyzer: DependencyAnalyzer = {
    id: "npm-dependencies",
    displayName: "npm package.json dependencies",
    ecosystem: "node",
    capabilities: [
        {
            technology: "node",
            capability: "declared-dependencies",
            level: "supported",
            notes: "Direct dependencies; resolved versions from package-lock.json when present.",
        },
    ],

    supports: (project: DetectedProject) => project.ecosystem === "node",

    async analyze(context: AnalysisContext, project: DetectedProject): Promise<DependencyOutput> {
        const manifest = project.manifests[0];
        const text = await context.files.readText(manifest);
        const pkg = text === undefined ? undefined : parsePackageJson(text);

        if (!pkg) {
            return {
                dependencies: [],
                warnings: [{
                    code: "manifest-invalid",
                    message: `${manifest} could not be read as JSON; its dependencies were not analyzed.`,
                    adapterId: this.id,
                    file: manifest,
                }],
            };
        }

        const lockfile = joinRoot(project.root, "package-lock.json");
        const lockText = context.files.has(lockfile) ? await context.files.readText(lockfile) : undefined;
        const resolved = lockText === undefined ? new Map<string, string>() : parsePackageLockVersions(lockText);

        const groups: ReadonlyArray<[Record<string, string>, DependencyType]> = [
            [pkg.dependencies, "runtime"],
            [pkg.devDependencies, "dev"],
            [pkg.peerDependencies, "peer"],
            [pkg.optionalDependencies, "optional"],
        ];

        const dependencies: NormalizedDependency[] = [];

        for (const [record, type] of groups) {
            for (const [name, requirement] of Object.entries(record).sort(([a], [b]) => a.localeCompare(b))) {
                const resolvedVersion = resolved.get(name);

                dependencies.push({
                    name,
                    ecosystem: "node",
                    versionRequirement: requirement,
                    ...(resolvedVersion ? { resolvedVersion } : {}),
                    type,
                    scope: "direct",
                    manifest,
                    projectRoot: project.root,
                    confidence: "high",
                    analyzer: this.id,
                });
            }
        }

        return { dependencies, warnings: [] };
    },
};
