import * as path from "node:path";

/**
 * The only filesystem access the core needs. Implementations exist for
 * Node.js (nodeFileSystem.ts) and VS Code (integration/vscodeFileSystem.ts).
 *
 * Paths are workspace-relative and use "/" separators.
 */
export interface WorkspaceFileSystem {
    /** Lists files. Implementations should already skip ignored directories. */
    listFiles(signal: AbortSignal, limit: number): Promise<string[]>;
    readText(relativePath: string): Promise<string>;
}

/** Directories that are never scanned. */
export const IGNORED_DIRECTORIES: readonly string[] = [
    "node_modules",
    ".git",
    "dist",
    "build",
    "out",
    ".next",
    "target",
    "coverage",
    ".gradle",
    ".idea",
    ".vscode-test",
    ".venv",
    "venv",
    "__pycache__",
    "vendor",
];

const TEMPLATE_ENV_SUFFIX = /\.(example|sample|template|dist)$/i;

/**
 * Real environment files hold secrets. The core never lists or reads them;
 * template files such as ".env.example" are allowed.
 */
export function isSecretEnvironmentFile(fileName: string): boolean {
    const lower = fileName.toLowerCase();

    return (
        (lower === ".env" || lower.startsWith(".env.")) &&
        !TEMPLATE_ENV_SUFFIX.test(lower)
    );
}

export function isIgnoredPath(relativePath: string): boolean {
    const segments = relativePath.split("/");
    const fileName = segments[segments.length - 1];

    return (
        segments
            .slice(0, -1)
            .some(segment => IGNORED_DIRECTORIES.includes(segment)) ||
        isSecretEnvironmentFile(fileName)
    );
}

export interface FileIndexOptions {
    maxFiles?: number;
    maxFileBytes?: number;
}

export const DEFAULT_MAX_FILES = 50_000;
export const DEFAULT_MAX_FILE_BYTES = 1024 * 1024;

/**
 * An immutable listing of the workspace plus cached, size-limited reads.
 * Built once per analysis so adapters never rescan the disk.
 */
export class FileIndex {
    public readonly paths: readonly string[];
    public readonly truncated: boolean;

    private readonly pathSet: Set<string>;
    private readonly byName = new Map<string, string[]>();
    private readonly byExtension = new Map<string, string[]>();
    private readonly cache = new Map<string, Promise<string | undefined>>();

    private constructor(
        private readonly fileSystem: WorkspaceFileSystem,
        paths: string[],
        truncated: boolean,
        private readonly maxFileBytes: number,
    ) {
        this.paths = paths;
        this.truncated = truncated;
        this.pathSet = new Set(paths);

        for (const file of paths) {
            const name = path.posix.basename(file).toLowerCase();
            const extension = path.posix.extname(name);

            this.push(this.byName, name, file);

            if (extension) {
                this.push(this.byExtension, extension, file);
            }
        }
    }

    public static async build(
        fileSystem: WorkspaceFileSystem,
        signal: AbortSignal,
        options: FileIndexOptions = {},
    ): Promise<FileIndex> {
        const maxFiles = options.maxFiles ?? DEFAULT_MAX_FILES;
        const listed = await fileSystem.listFiles(signal, maxFiles + 1);

        const normalized = listed
            .map(file => file.replace(/\\/g, "/"))
            .filter(file => !isIgnoredPath(file));

        const truncated = normalized.length > maxFiles;
        const paths = [...new Set(normalized)].sort().slice(0, maxFiles);

        return new FileIndex(
            fileSystem,
            paths,
            truncated,
            options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES,
        );
    }

    public has(file: string): boolean {
        return this.pathSet.has(file);
    }

    /** Files with this exact name (case-insensitive), in sorted order. */
    public withName(name: string): readonly string[] {
        return this.byName.get(name.toLowerCase()) ?? [];
    }

    /** Files with this extension, including the dot (case-insensitive). */
    public withExtension(extension: string): readonly string[] {
        return this.byExtension.get(extension.toLowerCase()) ?? [];
    }

    /** Files directly inside a directory ("." is the workspace root). */
    public inDirectory(directory: string): string[] {
        return this.paths.filter(file => dirname(file) === directory);
    }

    /** Files at any depth below a directory (the root contains everything). */
    public under(directory: string): string[] {
        if (directory === ".") {
            return [...this.paths];
        }

        const prefix = `${directory}/`;
        return this.paths.filter(file => file.startsWith(prefix));
    }

    /**
     * Reads a text file. Returns undefined when it is missing, unreadable or
     * larger than the size limit; failures never throw.
     */
    public readText(file: string): Promise<string | undefined> {
        if (!this.pathSet.has(file)) {
            return Promise.resolve(undefined);
        }

        let pending = this.cache.get(file);

        if (!pending) {
            pending = this.fileSystem
                .readText(file)
                .then(text =>
                    Buffer.byteLength(text, "utf8") > this.maxFileBytes
                        ? undefined
                        : text,
                )
                .catch(() => undefined);

            this.cache.set(file, pending);
        }

        return pending;
    }

    private push(map: Map<string, string[]>, key: string, file: string): void {
        const list = map.get(key);

        if (list) {
            list.push(file);
        } else {
            map.set(key, [file]);
        }
    }
}

/** Directory of a workspace-relative file; "." for the root. */
export function dirname(file: string): string {
    const directory = path.posix.dirname(file);
    return directory === "" ? "." : directory;
}

/** Joins a project root and a relative path without producing "./x". */
export function joinRoot(root: string, relative: string): string {
    return root === "." ? relative : `${root}/${relative}`;
}
