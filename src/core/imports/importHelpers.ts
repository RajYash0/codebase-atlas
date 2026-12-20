import * as path from "node:path";

import type { FileIndex } from "../fileIndex";

export const SOURCE_EXTENSIONS = [".js", ".jsx", ".ts", ".tsx", ".java"] as const;

/** Source files keyed by lower-case path, as the import graph has always matched them. */
export function indexSourceFiles(files: FileIndex): Map<string, string> {
    const map = new Map<string, string>();

    for (const file of files.paths) {
        const lower = file.toLowerCase();

        if ((SOURCE_EXTENSIONS as readonly string[]).includes(path.posix.extname(lower))) {
            map.set(lower, file);
        }
    }

    return map;
}
