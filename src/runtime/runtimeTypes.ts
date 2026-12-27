/**
 * Lifecycle status of a detected or managed runtime.
 */
export type RuntimeStatus =
    | 'detected'
    | 'starting'
    | 'checking'
    | 'running'
    | 'stopping'
    | 'stopped'
    | 'failed';

/**
 * General category of an application.
 */
export type RuntimeType =
    | 'frontend'
    | 'backend'
    | 'infrastructure'
    | 'unknown';

/**
 * Tool used to execute an application's startup command.
 */
export type RuntimeManagerKind =
    | 'npm'
    | 'yarn'
    | 'pnpm'
    | 'bun'
    | 'deno'
    | 'maven'
    | 'gradle'
    | 'python'
    | 'go'
    | 'cargo'
    | 'dotnet'
    | 'docker'
    | 'ruby'
    | 'php'
    | 'custom'
    | 'unknown';

/**
 * Command used to start a runtime process.
 */
export interface RuntimeCommand {
    executable: string;
    args: string[];
    cwd: string;
}

/**
 * A runnable project discovered in the workspace.
 */
export interface RuntimeProject {
    id: string;
    name: string;
    type: RuntimeType;
    manager: RuntimeManagerKind;
    directory: string;
    startCommand: RuntimeCommand;
    /** Human-readable framework, for example "Spring Boot" or "Vite". */
    framework?: string;
    /**
     * URL the application is expected to serve on. When set it is also used
     * as the readiness probe, so only provide it when it answers with a
     * successful status.
     */
    url?: string;
    /** "configured" for runtimes the user declared in settings. */
    source?: 'detected' | 'configured';
}

/**
 * Current state of a managed runtime process.
 */
export interface RuntimeProcess {
    project: RuntimeProject;
    status: RuntimeStatus;
    pid?: number;
    exitCode?: number | null;
    error?: string;
}

/**
 * Output stream associated with a runtime log entry.
 */
export type RuntimeLogStream =
    | 'stdout'
    | 'stderr'
    | 'system';

/**
 * Structured runtime log event.
 */
export interface RuntimeLogEvent {
    projectId: string;
    projectName: string;
    stream: RuntimeLogStream;
    message: string;
    timestamp: Date;
}

/**
 * Runtime status change event.
 */
export interface RuntimeStatusEvent {
    projectId: string;
    projectName: string;
    previousStatus?: RuntimeStatus;
    status: RuntimeStatus;
    pid?: number;
    exitCode?: number | null;
    error?: string;
}