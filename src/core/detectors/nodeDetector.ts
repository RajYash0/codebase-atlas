import { dirname, joinRoot } from "../fileIndex";
import type { AnalysisContext, DetectionOutput, ProjectDetector } from "../contracts";
import type { AnalysisWarning, DetectedProject, TechnologyFinding } from "../model";
import { parsePackageJson } from "../parsers/manifests";
import { createFinding, createProject, directoryLabel } from "./helpers";

interface NodeFramework {
    id: string;
    name: string;
    packages: string[];
    configFiles: string[];
}

const FRAMEWORKS: readonly NodeFramework[] = [
    { id: "react", name: "React", packages: ["react"], configFiles: [] },
    {
        id: "next",
        name: "Next.js",
        packages: ["next"],
        configFiles: ["next.config.js", "next.config.mjs", "next.config.ts"],
    },
    { id: "express", name: "Express", packages: ["express"], configFiles: [] },
    {
        id: "vite",
        name: "Vite",
        packages: ["vite"],
        configFiles: ["vite.config.js", "vite.config.mjs", "vite.config.ts"],
    },
    {
        id: "nestjs",
        name: "NestJS",
        packages: ["@nestjs/core"],
        configFiles: ["nest-cli.json"],
    },
    {
        id: "angular",
        name: "Angular",
        packages: ["@angular/core"],
        configFiles: ["angular.json"],
    },
    { id: "vue", name: "Vue", packages: ["vue"], configFiles: [] },
];

const LOCKFILES: ReadonlyArray<[file: string, id: string, name: string]> = [
    ["package-lock.json", "npm", "npm"],
    ["yarn.lock", "yarn", "Yarn"],
    ["pnpm-lock.yaml", "pnpm", "pnpm"],
    ["bun.lockb", "bun", "Bun"],
];

export const nodeDetector: ProjectDetector = {
    id: "node-detector",
    displayName: "Node.js / npm projects",
    capabilities: [
        { technology: "node", capability: "detection", level: "supported" },
        { technology: "javascript", capability: "detection", level: "supported" },
        { technology: "typescript", capability: "detection", level: "supported" },
        { technology: "react", capability: "detection", level: "supported" },
        { technology: "next", capability: "detection", level: "supported" },
        { technology: "express", capability: "detection", level: "supported" },
        { technology: "vite", capability: "detection", level: "supported" },
        { technology: "nestjs", capability: "detection", level: "supported" },
        { technology: "angular", capability: "detection", level: "supported" },
        { technology: "vue", capability: "detection", level: "supported" },
    ],

    async detect(context: AnalysisContext): Promise<DetectionOutput> {
        const projects: DetectedProject[] = [];
        const technologies: TechnologyFinding[] = [];
        const warnings: AnalysisWarning[] = [];

        for (const manifest of context.files.withName("package.json")) {
            if (context.signal.aborted) {
                break;
            }

            const root = dirname(manifest);
            const text = await context.files.readText(manifest);
            const pkg = text === undefined ? undefined : parsePackageJson(text);

            if (!pkg) {
                projects.push(
                    createProject("node", root, directoryLabel(root, context.workspaceName), [manifest]),
                );
                warnings.push({
                    code: "manifest-invalid",
                    message: `${manifest} could not be read as JSON, so its technologies were not detected.`,
                    adapterId: this.id,
                    file: manifest,
                });
                continue;
            }

            const hasWorkspaces =
                Array.isArray(pkg.workspaces) ||
                (typeof pkg.workspaces === "object" && pkg.workspaces !== null) ||
                context.files.has(joinRoot(root, "pnpm-workspace.yaml"));

            projects.push(
                createProject(
                    "node",
                    root,
                    pkg.name ?? directoryLabel(root, context.workspaceName),
                    [manifest],
                    hasWorkspaces,
                ),
            );

            technologies.push(
                createFinding(this.id, {
                    id: "node",
                    name: "Node.js",
                    kind: "runtime",
                    status: "detected",
                    confidence: "high",
                    projectRoot: root,
                    evidence: [{ kind: "manifest", file: manifest, detail: "package.json" }],
                }),
            );

            const declared = {
                ...pkg.optionalDependencies,
                ...pkg.devDependencies,
                ...pkg.dependencies,
            };

            for (const framework of FRAMEWORKS) {
                const dependencyName = framework.packages.find(name => name in declared);
                const peerName = framework.packages.find(name => name in pkg.peerDependencies);
                const configFile = framework.configFiles
                    .map(name => joinRoot(root, name))
                    .find(file => context.files.has(file));

                const evidence = [];

                if (dependencyName) {
                    evidence.push({
                        kind: "dependency" as const,
                        file: manifest,
                        detail: `${dependencyName}@${declared[dependencyName]}`,
                    });
                } else if (peerName) {
                    evidence.push({
                        kind: "dependency" as const,
                        file: manifest,
                        detail: `peer dependency ${peerName}@${pkg.peerDependencies[peerName]}`,
                    });
                }

                if (configFile) {
                    evidence.push({
                        kind: "framework-file" as const,
                        file: configFile,
                        detail: "framework configuration file",
                    });
                }

                if (evidence.length === 0) {
                    continue;
                }

                technologies.push(
                    createFinding(this.id, {
                        id: framework.id,
                        name: framework.name,
                        kind: "framework",
                        status: dependencyName ? "detected" : "strongly-inferred",
                        confidence: dependencyName ? "high" : "medium",
                        projectRoot: root,
                        evidence,
                        ...(dependencyName
                            ? {}
                            : {
                                notes: [
                                    peerName
                                        ? "Declared only as a peer dependency; this may be a library for the framework rather than an application."
                                        : "Found through its configuration file only; the package is not a declared dependency.",
                                ],
                            }),
                    }),
                );
            }

            const usesTypeScript =
                "typescript" in declared || context.files.has(joinRoot(root, "tsconfig.json"));

            if (usesTypeScript) {
                technologies.push(
                    createFinding(this.id, {
                        id: "typescript",
                        name: "TypeScript",
                        kind: "language",
                        status: "detected",
                        confidence: "high",
                        projectRoot: root,
                        evidence: [
                            "typescript" in declared
                                ? { kind: "dependency", file: manifest, detail: `typescript@${declared.typescript}` }
                                : { kind: "build-config", file: joinRoot(root, "tsconfig.json"), detail: "tsconfig.json" },
                        ],
                    }),
                );
            } else if (!hasWorkspaces) {
                technologies.push(
                    createFinding(this.id, {
                        id: "javascript",
                        name: "JavaScript",
                        kind: "language",
                        status: "strongly-inferred",
                        confidence: "medium",
                        projectRoot: root,
                        evidence: [
                            {
                                kind: "manifest",
                                file: manifest,
                                detail: "Node.js package without TypeScript",
                            },
                        ],
                    }),
                );
            }

            for (const [lockfile, id, name] of LOCKFILES) {
                const file = joinRoot(root, lockfile);

                if (context.files.has(file)) {
                    technologies.push(
                        createFinding(this.id, {
                            id,
                            name,
                            kind: "package-manager",
                            status: "detected",
                            confidence: "high",
                            projectRoot: root,
                            evidence: [{ kind: "lockfile", file, detail: lockfile }],
                        }),
                    );
                }
            }
        }

        return { projects, technologies, warnings };
    },
};
