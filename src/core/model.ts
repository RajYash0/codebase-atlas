/**
 * Normalized analysis model shared by every adapter, the engine,
 * the VS Code integration and the CLI.
 *
 * This module (like everything under src/core) must not import "vscode".
 */

import type { ApiDiscoveryResult, ConfidenceLevel } from "../api-explorer/types";

/** Reused from the API Explorer so confidence has one meaning everywhere. */
export type Confidence = ConfidenceLevel;

/**
 * How firmly a technology was identified.
 *
 * - detected: declared directly (a dependency, a manifest, a config file).
 * - strongly-inferred: evidence points to it but nothing declares it.
 * - weakly-inferred: only circumstantial evidence, such as source file extensions.
 * - ambiguous: several explanations fit; see `alternatives`.
 * - unsupported: files of this technology exist but no adapter understands them.
 */
export type DetectionStatus =
    | "detected"
    | "strongly-inferred"
    | "weakly-inferred"
    | "ambiguous"
    | "unsupported";

export type TechnologyKind =
    | "language"
    | "framework"
    | "build-tool"
    | "package-manager"
    | "runtime";

export type Ecosystem =
    | "node"
    | "java"
    | "python"
    | "go"
    | "rust"
    | "dotnet"
    | "php"
    | "ruby"
    | "unknown";

export type EvidenceKind =
    | "manifest"
    | "dependency"
    | "build-config"
    | "framework-file"
    | "lockfile"
    | "source-pattern"
    | "structure";

/** One observation that supports a finding. */
export interface Evidence {
    kind: EvidenceKind;
    /** Workspace-relative path of the file the evidence came from. */
    file: string;
    detail: string;
    line?: number;
}

export interface TechnologyFinding {
    /** Stable lower-case identifier, for example "spring-boot". */
    id: string;
    /** Display name, for example "Spring Boot". */
    name: string;
    kind: TechnologyKind;
    status: DetectionStatus;
    confidence: Confidence;
    /** Directory of the owning project, workspace-relative; "." for the root. */
    projectRoot: string;
    evidence: Evidence[];
    /** Candidate explanations when status is "ambiguous". */
    alternatives?: string[];
    notes?: string[];
    /** Ids of the adapters that contributed to this finding. */
    detectedBy: string[];
}

export interface DetectedProject {
    /** `${ecosystem}:${root}` */
    id: string;
    ecosystem: Ecosystem;
    /** Workspace-relative directory; "." for the workspace root. */
    root: string;
    name: string;
    /** Manifest files that define the project. */
    manifests: string[];
    /** True for a monorepo root that declares workspaces/modules. */
    isWorkspaceRoot?: boolean;
}

export type DependencyType =
    | "runtime"
    | "dev"
    | "test"
    | "peer"
    | "optional"
    | "build"
    | "unknown";

export interface NormalizedDependency {
    name: string;
    ecosystem: Ecosystem;
    /** Requirement exactly as declared, such as "^18.2.0" or "==1.0". */
    versionRequirement?: string;
    /** Only set when a lockfile or an exact pin states it. */
    resolvedVersion?: string;
    type: DependencyType;
    /**
     * "direct" for dependencies the project declares itself. "transitive" is
     * used only when a manifest explicitly records one (for example go.mod
     * "// indirect" entries); transitive graphs are never inferred.
     */
    scope: "direct" | "transitive";
    /** Manifest the dependency was read from. */
    manifest: string;
    projectRoot: string;
    confidence: Confidence;
    notes?: string[];
    analyzer: string;
}

/** File-level import relationship, as used by the architecture graph. */
export interface ImportEdge {
    source: string;
    target: string;
    type: "javascript-import" | "java-import";
    confidence: Confidence;
    analyzer: string;
}

export interface AnalysisWarning {
    code: string;
    message: string;
    adapterId?: string;
    file?: string;
}

export type AdapterRole =
    | "detector"
    | "dependencies"
    | "imports"
    | "api"
    | "inference";

export interface AdapterRun {
    adapterId: string;
    role: AdapterRole;
    status: "ok" | "failed" | "cancelled" | "skipped";
    durationMs: number;
    message?: string;
}

export type CapabilityName =
    | "detection"
    | "declared-dependencies"
    | "import-graph"
    | "api-discovery";

/**
 * - supported: implemented and covered by tests.
 * - experimental: implemented, but heuristic or lightly tested.
 * - detection-only: Atlas recognizes the technology and nothing more.
 */
export type SupportLevel = "supported" | "experimental" | "detection-only";

export interface CapabilityDeclaration {
    /** Technology id, e.g. "spring-boot", or an ecosystem id, e.g. "node". */
    technology: string;
    capability: CapabilityName;
    level: SupportLevel;
    notes?: string;
}

export interface CapabilityReport extends CapabilityDeclaration {
    adapterId: string;
}

export type AnalysisPhase =
    | "indexing"
    | "detecting"
    | "dependencies"
    | "imports"
    | "api"
    | "done";

export interface ProgressEvent {
    phase: AnalysisPhase;
    message: string;
    /** 1-based step number and total, for a progress bar. */
    step: number;
    totalSteps: number;
}

export interface AnalysisResult {
    workspaceName: string;
    projects: DetectedProject[];
    technologies: TechnologyFinding[];
    dependencies: NormalizedDependency[];
    imports: ImportEdge[];
    api: ApiDiscoveryResult;
    warnings: AnalysisWarning[];
    /** What every adapter did, including failures and skips. */
    runs: AdapterRun[];
    capabilities: CapabilityReport[];
    filesIndexed: number;
    /** True when the file limit stopped indexing early. */
    truncated: boolean;
    /** True when the analysis was cancelled; results are then partial. */
    cancelled: boolean;
    generatedAt: number;
}
