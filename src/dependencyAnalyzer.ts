import * as vscode from 'vscode';
import * as path from 'path';

export interface Dependency {
    source: string;
    target: string;
    type: 'javascript-import' | 'java-import';
}

const SOURCE_EXTENSIONS = [
    '.js',
    '.jsx',
    '.ts',
    '.tsx',
    '.java'
];

export async function analyzeDependencies(): Promise<Dependency[]> {
    const dependencies: Dependency[] = [];

    const workspaceFolders = vscode.workspace.workspaceFolders;

    if (!workspaceFolders || workspaceFolders.length === 0) {
        return dependencies;
    }

    const files = await vscode.workspace.findFiles(
        '**/*',
        '**/{node_modules,.git,dist,build,out,.next,target,.vscode-test}/**'
    );

    console.log(
        '[Codebase Atlas] Total files discovered:',
        files.length
    );

    // Map normalized file paths to their original workspace-relative paths.
    const fileMap = new Map<string, string>();

    for (const file of files) {
        const relativePath = vscode.workspace.asRelativePath(file);

        const normalizedPath = relativePath
            .replace(/\\/g, '/')
            .toLowerCase();

        const extension = path.posix.extname(normalizedPath);

        if (SOURCE_EXTENSIONS.includes(extension)) {
            fileMap.set(normalizedPath, relativePath);
        }
    }

    // Analyze imports in every supported source file.
    for (const [normalizedSource, sourcePath] of fileMap) {
        const sourceUri = vscode.Uri.joinPath(
            workspaceFolders[0].uri,
            sourcePath
        );

        let content: string;

        try {
            const bytes = await vscode.workspace.fs.readFile(sourceUri);
            content = Buffer.from(bytes).toString('utf8');
        } catch (error) {
            console.error(
                `[Codebase Atlas] Could not read ${sourcePath}:`,
                error
            );
            continue;
        }

        const extension = path.posix.extname(normalizedSource);

        // Java import analysis.
        if (extension === '.java') {
            const javaImports = content.matchAll(
                /^\s*import\s+(?:static\s+)?([\w.]+(?:\.\*)?)\s*;/gm
            );

            for (const match of javaImports) {
                const importedName = match[1];

                // Skip wildcard imports because they do not identify one class.
                if (importedName.endsWith('.*')) {
                    continue;
                }

                const className = importedName.split('.').pop();

                if (!className) {
                    continue;
                }

                const expectedSuffix = `/${className.toLowerCase()}.java`;

                // Match the imported class against files in the workspace.
                for (const [normalizedTarget, targetPath] of fileMap) {
                    if (
                        normalizedTarget.endsWith(expectedSuffix) &&
                        normalizedTarget !== normalizedSource
                    ) {
                        dependencies.push({
                            source: sourcePath,
                            target: targetPath,
                            type: 'java-import'
                        });

                        break;
                    }
                }
            }

            continue;
        }

        // JavaScript and TypeScript import/export analysis.
        const jsImports = content.matchAll(
            /(?:\bimport\s+(?:[^'"]*?\s+from\s+)?|\bexport\s+[^'"]*?\s+from\s+|\bimport\s*\()\s*['"]([^'"]+)['"]/g
        );

        for (const match of jsImports) {
            const importPath = match[1];

            // Resolve relative imports only for now.
            if (!importPath.startsWith('.')) {
                continue;
            }

            const sourceDirectory = path.posix.dirname(normalizedSource);

            const resolvedBase = path.posix.normalize(
                path.posix.join(sourceDirectory, importPath)
            );

            const candidates = [
                resolvedBase,
                ...SOURCE_EXTENSIONS.map(
                    extension => `${resolvedBase}${extension}`
                ),
                ...SOURCE_EXTENSIONS.map(
                    extension => `${resolvedBase}/index${extension}`
                )
            ];

            // Find the matching file using normalized, lowercase paths.
            for (const candidate of candidates) {
                const targetPath = fileMap.get(candidate.toLowerCase());

                if (
                    targetPath &&
                    candidate.toLowerCase() !== normalizedSource
                ) {
                    dependencies.push({
                        source: sourcePath,
                        target: targetPath,
                        type: 'javascript-import'
                    });

                    console.log(
                        '[Codebase Atlas] Dependency found:',
                        sourcePath,
                        '->',
                        targetPath
                    );

                    break;
                }
            }
        }
    }

    // Remove duplicate dependency relationships.
    const uniqueDependencies = new Map<string, Dependency>();

    for (const dependency of dependencies) {
        const key = `${dependency.source}|${dependency.target}|${dependency.type}`;

        uniqueDependencies.set(key, dependency);
    }

    const uniqueResults = [...uniqueDependencies.values()];

    console.log(
        `[Codebase Atlas] Total dependencies discovered: ${uniqueResults.length}`
    );

    return uniqueResults;
}