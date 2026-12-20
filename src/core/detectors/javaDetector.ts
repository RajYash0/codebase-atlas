import { dirname } from "../fileIndex";
import type { AnalysisContext, DetectionOutput, ProjectDetector } from "../contracts";
import type { AnalysisWarning, DetectedProject, Evidence, TechnologyFinding } from "../model";
import { parsePom, stripGradleComments } from "../parsers/manifests";
import { createFinding, createProject, directoryLabel } from "./helpers";

const GRADLE_FILES = [
    "build.gradle",
    "build.gradle.kts",
    "settings.gradle",
    "settings.gradle.kts",
];

export const javaDetector: ProjectDetector = {
    id: "java-detector",
    displayName: "Java (Maven / Gradle / Spring Boot)",
    capabilities: [
        { technology: "java", capability: "detection", level: "supported" },
        { technology: "maven", capability: "detection", level: "supported" },
        { technology: "gradle", capability: "detection", level: "supported" },
        { technology: "spring-boot", capability: "detection", level: "supported" },
        { technology: "spring-web", capability: "detection", level: "supported" },
    ],

    async detect(context: AnalysisContext): Promise<DetectionOutput> {
        const warnings: AnalysisWarning[] = [];
        const projects: DetectedProject[] = [];
        const technologies: TechnologyFinding[] = [];

        const pomsByRoot = new Map<string, string>();
        const gradleByRoot = new Map<string, string[]>();

        for (const pom of context.files.withName("pom.xml")) {
            pomsByRoot.set(dirname(pom), pom);
        }

        for (const name of GRADLE_FILES) {
            for (const file of context.files.withName(name)) {
                const root = dirname(file);
                gradleByRoot.set(root, [...(gradleByRoot.get(root) ?? []), file]);
            }
        }

        const roots = [...new Set([...pomsByRoot.keys(), ...gradleByRoot.keys()])].sort();

        for (const root of roots) {
            if (context.signal.aborted) {
                break;
            }

            const pomFile = pomsByRoot.get(root);
            const gradleFiles = gradleByRoot.get(root) ?? [];
            const evidence = { spring: [] as Evidence[], web: [] as Evidence[] };
            let isWorkspaceRoot = false;
            let projectName = directoryLabel(root, context.workspaceName);

            if (pomFile) {
                const text = await context.files.readText(pomFile);
                const pom = text === undefined ? undefined : parsePom(text);

                if (!pom) {
                    warnings.push({
                        code: "manifest-invalid",
                        message: `${pomFile} is not a readable Maven project file, so Maven details were not detected.`,
                        adapterId: this.id,
                        file: pomFile,
                    });
                } else {
                    projectName = pom.artifactId ?? projectName;
                    isWorkspaceRoot = pom.modules.length > 0;

                    if (
                        pom.parent?.artifactId === "spring-boot-starter-parent" ||
                        pom.dependencies.some(dep => dep.groupId === "org.springframework.boot") ||
                        pom.plugins.includes("org.springframework.boot:spring-boot-maven-plugin")
                    ) {
                        const detail = pom.parent?.artifactId === "spring-boot-starter-parent"
                            ? "parent spring-boot-starter-parent"
                            : pom.plugins.includes("org.springframework.boot:spring-boot-maven-plugin")
                                ? "spring-boot-maven-plugin"
                                : "org.springframework.boot dependency";

                        evidence.spring.push({ kind: "build-config", file: pomFile, detail });
                    }

                    if (pom.dependencies.some(dep => dep.artifactId === "spring-boot-starter-web")) {
                        evidence.web.push({ kind: "dependency", file: pomFile, detail: "spring-boot-starter-web" });
                    }
                }

                technologies.push(
                    createFinding(this.id, {
                        id: "maven",
                        name: "Maven",
                        kind: "build-tool",
                        status: "detected",
                        confidence: "high",
                        projectRoot: root,
                        evidence: [{ kind: "manifest", file: pomFile, detail: "pom.xml" }],
                    }),
                );
            }

            if (gradleFiles.length > 0) {
                for (const file of gradleFiles.filter(name => /build\.gradle(\.kts)?$/.test(name))) {
                    const text = await context.files.readText(file);

                    if (text === undefined) {
                        continue;
                    }

                    const script = stripGradleComments(text);

                    if (/org\.springframework\.boot|spring-boot-starter/.test(script)) {
                        evidence.spring.push({
                            kind: "build-config",
                            file,
                            detail: "Spring Boot plugin or starter",
                        });
                    }

                    if (/spring-boot-starter-web(?!flux)/.test(script)) {
                        evidence.web.push({ kind: "dependency", file, detail: "spring-boot-starter-web" });
                    }
                }

                technologies.push(
                    createFinding(this.id, {
                        id: "gradle",
                        name: "Gradle",
                        kind: "build-tool",
                        status: "detected",
                        confidence: "high",
                        projectRoot: root,
                        evidence: gradleFiles.map(file => ({
                            kind: "manifest" as const,
                            file,
                            detail: file.split("/").pop() ?? file,
                        })),
                    }),
                );
            }

            if (pomFile && gradleFiles.length > 0) {
                technologies.push(
                    createFinding(this.id, {
                        id: "maven-or-gradle",
                        name: "Maven or Gradle",
                        kind: "build-tool",
                        status: "ambiguous",
                        confidence: "low",
                        projectRoot: root,
                        alternatives: ["maven", "gradle"],
                        evidence: [
                            { kind: "manifest", file: pomFile, detail: "pom.xml" },
                            { kind: "manifest", file: gradleFiles[0], detail: "Gradle build file" },
                        ],
                        notes: [
                            "Both Maven and Gradle build files exist in this directory; Atlas cannot tell which is authoritative.",
                        ],
                    }),
                );
            }

            const javaFiles = context.files
                .under(root)
                .filter(file => file.endsWith(".java"));

            technologies.push(
                createFinding(this.id, {
                    id: "java",
                    name: "Java",
                    kind: "language",
                    status: javaFiles.length > 0 ? "detected" : "strongly-inferred",
                    confidence: javaFiles.length > 0 ? "high" : "medium",
                    projectRoot: root,
                    evidence: javaFiles.length > 0
                        ? [{ kind: "source-pattern", file: javaFiles[0], detail: `${javaFiles.length} .java file(s)` }]
                        : [{ kind: "manifest", file: pomFile ?? gradleFiles[0], detail: "JVM build file" }],
                    ...(javaFiles.length > 0
                        ? {}
                        : { notes: ["No .java files found; the JVM project may use Kotlin, Scala or another language."] }),
                }),
            );

            if (evidence.spring.length > 0) {
                technologies.push(
                    createFinding(this.id, {
                        id: "spring-boot",
                        name: "Spring Boot",
                        kind: "framework",
                        status: "detected",
                        confidence: "high",
                        projectRoot: root,
                        evidence: evidence.spring,
                    }),
                );
            }

            if (evidence.web.length > 0) {
                technologies.push(
                    createFinding(this.id, {
                        id: "spring-web",
                        name: "Spring Web",
                        kind: "framework",
                        status: "detected",
                        confidence: "high",
                        projectRoot: root,
                        evidence: evidence.web,
                    }),
                );
            }

            projects.push(
                createProject(
                    "java",
                    root,
                    projectName,
                    [...(pomFile ? [pomFile] : []), ...gradleFiles],
                    isWorkspaceRoot,
                ),
            );
        }

        return { projects, technologies, warnings };
    },
};
