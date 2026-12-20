import type { ApiDiscoveryResult } from "../api-explorer/types";
import type { FileIndex } from "./fileIndex";
import type {
    AnalysisWarning,
    CapabilityDeclaration,
    DetectedProject,
    Ecosystem,
    ImportEdge,
    NormalizedDependency,
    TechnologyFinding,
} from "./model";

/**
 * Adapter contracts.
 *
 * Adapters are plain objects: they receive an AnalysisContext, return
 * normalized data and never touch VS Code. Throwing is allowed; the engine
 * isolates failures per adapter.
 */

/** What every adapter must declare about itself. */
export interface AdapterMetadata {
    /** Unique across all adapters; used for ordering and provenance. */
    readonly id: string;
    readonly displayName: string;
    /**
     * Technologies this adapter handles and how deeply. Used for capability
     * reporting and to decide which languages count as "unsupported".
     */
    readonly capabilities: readonly CapabilityDeclaration[];
}

/** What an adapter may use during analysis. */
export interface AnalysisContext {
    readonly files: FileIndex;
    readonly signal: AbortSignal;
    readonly workspaceName: string;
    /** Filled in after detection has run; empty during detection. */
    readonly projects: readonly DetectedProject[];
    readonly technologies: readonly TechnologyFinding[];
}

export interface DetectionOutput {
    projects: DetectedProject[];
    technologies: TechnologyFinding[];
    warnings: AnalysisWarning[];
}

/**
 * Finds projects and the technologies they use from manifests, dependency
 * declarations and configuration. A detector must not claim a technology
 * from a generic file alone; weak signals are reported with a weak status.
 */
export interface ProjectDetector extends AdapterMetadata {
    detect(context: AnalysisContext): Promise<DetectionOutput>;
}

export interface DependencyOutput {
    dependencies: NormalizedDependency[];
    warnings: AnalysisWarning[];
}

/** Reads the dependencies a project declares in its manifests. */
export interface DependencyAnalyzer extends AdapterMetadata {
    readonly ecosystem: Ecosystem;
    supports(project: DetectedProject): boolean;
    analyze(
        context: AnalysisContext,
        project: DetectedProject,
    ): Promise<DependencyOutput>;
}

export interface ImportOutput {
    edges: ImportEdge[];
    warnings: AnalysisWarning[];
}

/** Builds the file-level import graph for the architecture view. */
export interface ImportAnalyzer extends AdapterMetadata {
    analyze(context: AnalysisContext): Promise<ImportOutput>;
}

/** Discovers HTTP endpoints from specifications or source code. */
export interface ApiDiscoveryProvider extends AdapterMetadata {
    /** Cheap check so providers can opt out of workspaces they cannot help with. */
    appliesTo(context: AnalysisContext): boolean;
    discover(context: AnalysisContext): Promise<ApiDiscoveryResult>;
}
