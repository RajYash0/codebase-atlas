import * as fs from "node:fs/promises";
import * as path from "node:path";

import { IGNORED_DIRECTORIES, isSecretEnvironmentFile } from "./fileIndex";
import type { WorkspaceFileSystem } from "./fileIndex";

/**
 * Reads a directory tree with Node.js. Ignored directories are never
 * entered, symbolic links are not followed, and real .env files are skipped.
 */
export function createNodeFileSystem(rootDirectory: string): WorkspaceFileSystem {
    const root = path.resolve(rootDirectory);

    return {
        async listFiles(signal, limit) {
            const files: string[] = [];

            const walk = async (directory: string, prefix: string): Promise<void> => {
                if (signal.aborted || files.length >= limit) {
                    return;
                }

                const entries = await fs.readdir(directory, { withFileTypes: true });

                entries.sort((a, b) => a.name.localeCompare(b.name));

                for (const entry of entries) {
                    if (signal.aborted || files.length >= limit) {
                        return;
                    }

                    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;

                    if (entry.isSymbolicLink()) {
                        continue;
                    }

                    if (entry.isDirectory()) {
                        if (!IGNORED_DIRECTORIES.includes(entry.name)) {
                            await walk(path.join(directory, entry.name), relative);
                        }
                    } else if (entry.isFile() && !isSecretEnvironmentFile(entry.name)) {
                        files.push(relative);
                    }
                }
            };

            await walk(root, "");
            return files;
        },

        async readText(relativePath) {
            const absolute = path.resolve(root, relativePath);

            // Refuse to read outside the workspace root.
            if (absolute !== root && !absolute.startsWith(root + path.sep)) {
                throw new Error("Path is outside the workspace.");
            }

            return fs.readFile(absolute, "utf8");
        },
    };
}

/** In-memory file system, used by tests and embedders. */
export function createMemoryFileSystem(
    files: Record<string, string>,
): WorkspaceFileSystem {
    return {
        listFiles: async () => Object.keys(files),
        readText: async relativePath => {
            const text = files[relativePath];

            if (text === undefined) {
                throw new Error(`No such file: ${relativePath}`);
            }

            return text;
        },
    };
}
