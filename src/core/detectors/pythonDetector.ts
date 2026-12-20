import { joinRoot } from "../fileIndex";
import type { AnalysisContext, DetectionOutput, ProjectDetector } from "../contracts";
import type { AnalysisWarning, DetectedProject, TechnologyFinding } from "../model";
import { createFinding, createProject, directoryLabel } from "./helpers";
import { pythonManifestsByRoot, readPythonRequirements } from "./pythonSupport";

const FRAMEWORKS = [
    { id: "fastapi", name: "FastAPI", package: "fastapi" },
    { id: "flask", name: "Flask", package: "flask" },
    { id: "django", name: "Django", package: "django" },
] as const;

export const pythonDetector: ProjectDetector = {
    id: "python-detector",
    displayName: "Python projects",
    capabilities: [
        { technology: "python", capability: "detection", level: "supported" },
        { technology: "fastapi", capability: "detection", level: "supported" },
        { technology: "flask", capability: "detection", level: "supported" },
        { technology: "django", capability: "detection", level: "supported" },
    ],

    async detect(context: AnalysisContext): Promise<DetectionOutput> {
        const projects: DetectedProject[] = [];
        const technologies: TechnologyFinding[] = [];
        const warnings: AnalysisWarning[] = [];

        for (const [root, manifests] of [...pythonManifestsByRoot(context.files)].sort()) {
            if (context.signal.aborted) {
                break;
            }

            projects.push(
                createProject("python", root, directoryLabel(root, context.workspaceName), manifests),
            );

            technologies.push(
                createFinding(this.id, {
                    id: "python",
                    name: "Python",
                    kind: "language",
                    status: "detected",
                    confidence: "high",
                    projectRoot: root,
                    evidence: manifests.map(file => ({
                        kind: "manifest" as const,
                        file,
                        detail: file.split("/").pop() ?? file,
                    })),
                }),
            );

            const { requirements, unreadable } = await readPythonRequirements(context.files, manifests);

            for (const file of unreadable) {
                warnings.push({
                    code: "manifest-unreadable",
                    message: `${file} could not be read.`,
                    adapterId: this.id,
                    file,
                });
            }

            const managePy = joinRoot(root, "manage.py");
            const managePyText = context.files.has(managePy)
                ? await context.files.readText(managePy)
                : undefined;
            const managePyIsDjango = managePyText?.includes("DJANGO_SETTINGS_MODULE") ?? false;

            for (const framework of FRAMEWORKS) {
                const declared = requirements.find(item => item.normalizedName === framework.package);
                const evidence = [
                    ...(declared
                        ? [{
                            kind: "dependency" as const,
                            file: declared.manifest,
                            detail: `${declared.name}${declared.requirement ?? ""}`,
                        }]
                        : []),
                    ...(framework.id === "django" && managePyIsDjango
                        ? [{ kind: "framework-file" as const, file: managePy, detail: "manage.py sets DJANGO_SETTINGS_MODULE" }]
                        : []),
                ];

                if (evidence.length > 0) {
                    technologies.push(
                        createFinding(this.id, {
                            id: framework.id,
                            name: framework.name,
                            kind: "framework",
                            status: declared ? "detected" : "strongly-inferred",
                            confidence: declared ? "high" : "medium",
                            projectRoot: root,
                            evidence,
                        }),
                    );
                }
            }

        }

        return { projects, technologies, warnings };
    },
};
