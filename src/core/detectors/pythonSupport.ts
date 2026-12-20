import { dirname } from "../fileIndex";
import type { FileIndex } from "../fileIndex";
import { parsePyproject, parseRequirementsTxt } from "../parsers/manifests";
import type { PythonRequirement } from "../parsers/manifests";

export interface PythonProjectRequirement extends PythonRequirement {
    manifest: string;
}

export const PYTHON_MANIFEST = /^(pyproject\.toml|setup\.py|setup\.cfg|pipfile|requirements[\w.-]*\.txt)$/i;

/** Python manifest files grouped by directory. */
export function pythonManifestsByRoot(files: FileIndex): Map<string, string[]> {
    const result = new Map<string, string[]>();

    for (const file of files.paths) {
        const name = file.split("/").pop() ?? file;

        if (PYTHON_MANIFEST.test(name)) {
            const root = dirname(file);
            result.set(root, [...(result.get(root) ?? []), file]);
        }
    }

    return result;
}

/**
 * Reads declared requirements for one Python project directory.
 * Shared by the detector (framework evidence) and the dependency analyzer.
 */
export async function readPythonRequirements(
    files: FileIndex,
    manifests: readonly string[],
): Promise<{ requirements: PythonProjectRequirement[]; skipped: number; unreadable: string[] }> {
    const requirements: PythonProjectRequirement[] = [];
    const unreadable: string[] = [];
    let skipped = 0;

    for (const manifest of manifests) {
        const name = (manifest.split("/").pop() ?? manifest).toLowerCase();
        const text = await files.readText(manifest);

        if (text === undefined) {
            unreadable.push(manifest);
            continue;
        }

        if (name === "pyproject.toml") {
            requirements.push(...parsePyproject(text).map(item => ({ ...item, manifest })));
        } else if (name.startsWith("requirements")) {
            const group = /dev|test/.test(name) ? "dev" : "runtime";
            const parsed = parseRequirementsTxt(text, group);
            skipped += parsed.skipped;
            requirements.push(...parsed.requirements.map(item => ({ ...item, manifest })));
        }
    }

    return { requirements, skipped, unreadable };
}
