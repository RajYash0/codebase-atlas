import { combineApiResults } from "./api/combine";
import type { AnalysisContext } from "./contracts";
import { FileIndex } from "./fileIndex";
import type { WorkspaceFileSystem } from "./fileIndex";
import { LANGUAGE_BY_EXTENSION } from "./languages";
import { mergeDependencies, mergeProjects, mergeTechnologies } from "./merge";
import type {
    AdapterRole,
    AdapterRun,
    AnalysisPhase,
    AnalysisResult,
    AnalysisWarning,
    DetectedProject,
    ImportEdge,
    NormalizedDependency,
    ProgressEvent,
    TechnologyFinding,
} from "./model";
import type { AdapterRegistry } from "./registry";
import type { ApiDiscoveryResult } from "../api-explorer/types";

export interface AnalyzeOptions {
    fileSystem: WorkspaceFileSystem;
    workspaceName?: string;
    signal?: AbortSignal;
    onProgress?: (event: ProgressEvent) => void;
    /** Which analyses to run after detection. Detection always runs. */
    include?: {
        dependencies?: boolean;
        imports?: boolean;
        api?: boolean;
    };
    maxFiles?: number;
}

function messageOf(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/**
 * Orchestrates the registered adapters.
 *
 * The engine owns indexing, ordering, merging, error isolation,
 * cancellation and progress. It contains no technology-specific logic:
 * everything that knows about a language or framework lives in an adapter.
 */
export class AnalysisEngine {
    public constructor(private readonly registry: AdapterRegistry) {}

    public async analyze(options: AnalyzeOptions): Promise<AnalysisResult> {
        const signal = options.signal ?? new AbortController().signal;
        const workspaceName = options.workspaceName ?? "workspace";
        const include = {
            dependencies: options.include?.dependencies ?? true,
            imports: options.include?.imports ?? false,
            api: options.include?.api ?? true,
        };

        const runs: AdapterRun[] = [];
        const warnings: AnalysisWarning[] = [];

        const totalSteps =
            3 + Number(include.dependencies) + Number(include.imports) + Number(include.api);
        let step = 0;

        const progress = (phase: AnalysisPhase, message: string): void => {
            step++;
            options.onProgress?.({ phase, message, step: Math.min(step, totalSteps), totalSteps });
        };

        const runAdapter = async <T>(
            role: AdapterRole,
            adapterId: string,
            work: () => Promise<T>,
        ): Promise<T | undefined> => {
            const started = Date.now();

            if (signal.aborted) {
                runs.push({ adapterId, role, status: "cancelled", durationMs: 0 });
                return undefined;
            }

            try {
                const value = await work();
                runs.push({
                    adapterId,
                    role,
                    status: signal.aborted ? "cancelled" : "ok",
                    durationMs: Date.now() - started,
                });
                return value;
            } catch (error: unknown) {
                runs.push({
                    adapterId,
                    role,
                    status: "failed",
                    durationMs: Date.now() - started,
                    message: messageOf(error),
                });
                warnings.push({
                    code: "adapter-failed",
                    message: `${adapterId} failed: ${messageOf(error)}`,
                    adapterId,
                });
                return undefined;
            }
        };

        const empty = (files: number, truncated: boolean): AnalysisResult => ({
            workspaceName,
            projects: [],
            technologies: [],
            dependencies: [],
            imports: [],
            api: { endpoints: [], sourceFiles: [], warnings: [], discoveredAt: Date.now() },
            warnings,
            runs,
            capabilities: this.registry.describeCapabilities(),
            filesIndexed: files,
            truncated,
            cancelled: signal.aborted,
            generatedAt: Date.now(),
        });

        // ---- indexing ----
        progress("indexing", "Indexing workspace files");

        let files: FileIndex;

        try {
            files = await FileIndex.build(options.fileSystem, signal, { maxFiles: options.maxFiles });
        } catch (error: unknown) {
            warnings.push({
                code: "index-failed",
                message: `The workspace could not be listed: ${messageOf(error)}`,
            });
            return empty(0, false);
        }

        if (files.truncated) {
            warnings.push({
                code: "file-limit",
                message: `Only the first ${files.paths.length} files were analyzed; the workspace is larger.`,
            });
        }

        const baseContext = {
            files,
            signal,
            workspaceName,
            projects: [] as readonly DetectedProject[],
            technologies: [] as readonly TechnologyFinding[],
        };

        // ---- detection ----
        progress("detecting", "Detecting projects and technologies");

        const detectedProjects: DetectedProject[] = [];
        const detectedTechnologies: TechnologyFinding[] = [];

        for (const detector of this.registry.detectors) {
            const output = await runAdapter("detector", detector.id, () => detector.detect(baseContext));

            if (output) {
                detectedProjects.push(...output.projects);
                detectedTechnologies.push(...output.technologies);
                warnings.push(...output.warnings);
            }
        }

        const projects = mergeProjects(detectedProjects);
        const inferred = this.inferFromSources(files, detectedTechnologies);
        const technologies = mergeTechnologies([...detectedTechnologies, ...inferred]);

        const context: AnalysisContext = { ...baseContext, projects, technologies };

        // ---- declared dependencies ----
        let dependencies: NormalizedDependency[] = [];

        if (include.dependencies) {
            progress("dependencies", "Reading declared dependencies");

            const collected: NormalizedDependency[] = [];

            for (const analyzer of this.registry.dependencyAnalyzers) {
                await runAdapter("dependencies", analyzer.id, async () => {
                    const failures: string[] = [];

                    for (const project of projects.filter(candidate => analyzer.supports(candidate))) {
                        if (signal.aborted) {
                            break;
                        }

                        try {
                            const output = await analyzer.analyze(context, project);
                            collected.push(...output.dependencies);
                            warnings.push(...output.warnings);
                        } catch (error: unknown) {
                            failures.push(`${project.root}: ${messageOf(error)}`);
                            warnings.push({
                                code: "adapter-failed",
                                message: `${analyzer.id} failed for ${project.root}: ${messageOf(error)}`,
                                adapterId: analyzer.id,
                            });
                        }
                    }

                    if (failures.length > 0) {
                        throw new Error(failures.join("; "));
                    }
                });
            }

            dependencies = mergeDependencies(collected);
        }

        // ---- import graph ----
        const edges = new Map<string, ImportEdge>();

        if (include.imports) {
            progress("imports", "Resolving file imports");

            for (const analyzer of this.registry.importAnalyzers) {
                const output = await runAdapter("imports", analyzer.id, () => analyzer.analyze(context));

                for (const edge of output?.edges ?? []) {
                    edges.set(`${edge.source}|${edge.target}|${edge.type}`, edge);
                }

                warnings.push(...(output?.warnings ?? []));
            }
        }

        // ---- API discovery ----
        let api: ApiDiscoveryResult = { endpoints: [], sourceFiles: [], warnings: [], discoveredAt: Date.now() };

        if (include.api) {
            progress("api", "Discovering API endpoints");

            const results: ApiDiscoveryResult[] = [];

            for (const provider of this.registry.apiProviders) {
                if (!provider.appliesTo(context)) {
                    runs.push({
                        adapterId: provider.id,
                        role: "api",
                        status: "skipped",
                        durationMs: 0,
                        message: "Not applicable to this workspace.",
                    });
                    continue;
                }

                const result = await runAdapter("api", provider.id, () => provider.discover(context));

                if (result) {
                    results.push(result);
                }
            }

            api = combineApiResults(results);
        }

        progress("done", "Analysis complete");

        return {
            workspaceName,
            projects,
            technologies,
            dependencies,
            imports: [...edges.values()].sort(
                (a, b) =>
                    a.source.localeCompare(b.source) ||
                    a.target.localeCompare(b.target) ||
                    a.type.localeCompare(b.type),
            ),
            api,
            warnings,
            runs,
            capabilities: this.registry.describeCapabilities(),
            filesIndexed: files.paths.length,
            truncated: files.truncated,
            cancelled: signal.aborted,
            generatedAt: Date.now(),
        };
    }

    /**
     * Languages that appear in source files but were not found through a
     * manifest. A language that some adapter recognizes is only weakly
     * inferred; one that no adapter recognizes is reported as unsupported so
     * users are told what Atlas cannot analyze instead of being left to assume.
     */
    private inferFromSources(
        files: FileIndex,
        findings: readonly TechnologyFinding[],
    ): TechnologyFinding[] {
        const recognized = this.registry.recognizedTechnologies();
        const covered = new Set(
            findings.filter(finding => finding.kind === "language").map(finding => finding.id),
        );

        // JavaScript files inside a TypeScript project are not a separate finding.
        if (covered.has("typescript")) {
            covered.add("javascript");
        }

        const byLanguage = new Map<string, { name: string; files: string[] }>();

        for (const [extension, language] of Object.entries(LANGUAGE_BY_EXTENSION)) {
            const matching = files.withExtension(extension);

            if (matching.length > 0) {
                const entry = byLanguage.get(language.id) ?? { name: language.name, files: [] };
                entry.files.push(...matching);
                byLanguage.set(language.id, entry);
            }
        }

        const inferred: TechnologyFinding[] = [];

        for (const [id, { name, files: languageFiles }] of [...byLanguage].sort(([a], [b]) => a.localeCompare(b))) {
            if (covered.has(id)) {
                continue;
            }

            const sample = [...languageFiles].sort()[0];
            const evidence = [
                {
                    kind: "source-pattern" as const,
                    file: sample,
                    detail: `${languageFiles.length} ${name} source file(s), no project manifest`,
                },
            ];

            inferred.push(
                recognized.has(id)
                    ? {
                        id,
                        name,
                        kind: "language",
                        status: "weakly-inferred",
                        confidence: "low",
                        projectRoot: ".",
                        evidence,
                        notes: ["Inferred from file extensions only; no manifest declares this project."],
                        detectedBy: ["source-inference"],
                    }
                    : {
                        id,
                        name,
                        kind: "language",
                        status: "unsupported",
                        confidence: "high",
                        projectRoot: ".",
                        evidence,
                        notes: [`No Atlas adapter understands ${name}; its files are not analyzed.`],
                        detectedBy: ["source-inference"],
                    },
            );
        }

        return inferred;
    }
}
