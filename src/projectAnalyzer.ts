import * as vscode from 'vscode';
import * as path from 'path';

export interface ProjectStructure {
    frontend: string[];
    backend: string[];
    configuration: string[];
    tests: string[];
    documentation: string[];
    other: string[];
}

export async function analyzeProject(): Promise<ProjectStructure> {
    const result: ProjectStructure = {
        frontend: [],
        backend: [],
        configuration: [],
        tests: [],
        documentation: [],
        other: []
    };

    const workspaceFolders = vscode.workspace.workspaceFolders;

    if (!workspaceFolders || workspaceFolders.length === 0) {
        return result;
    }

    const files = await vscode.workspace.findFiles(
        '**/*',
        '**/{node_modules,.git,dist,build,out,.next,target,.vscode-test}/**'
    );

    for (const file of files) {
        const relativePath = vscode.workspace.asRelativePath(file);
        const normalizedPath = relativePath.replace(/\\/g, '/').toLowerCase();
        const fileName = path.posix.basename(normalizedPath);
        const extension = path.posix.extname(fileName);

        // Hide real environment files from the report.
        if (
            fileName === '.env' ||
            (fileName.startsWith('.env.') && !fileName.endsWith('.example'))
        ) {
            continue;
        }

        // Documentation files
        if (
            extension === '.md' ||
            extension === '.mdx' ||
            fileName === 'readme'
        ) {
            result.documentation.push(relativePath);
            continue;
        }

        // Test files and test directories
        if (
            normalizedPath.includes('/__tests__/') ||
            normalizedPath.includes('/tests/') ||
            normalizedPath.includes('/test/') ||
            /\.(test|spec)\.[^.]+$/.test(fileName)
        ) {
            result.tests.push(relativePath);
            continue;
        }

        // Configuration and build files
        if (
            fileName === 'package.json' ||
            fileName === 'package-lock.json' ||
            fileName === 'pom.xml' ||
            fileName === 'vite.config.js' ||
            fileName === 'vite.config.ts' ||
            fileName === 'tsconfig.json' ||
            fileName === '.gitignore' ||
            fileName === '.env' ||
            fileName.startsWith('.env.') ||
            fileName.endsWith('.properties') ||
            fileName.endsWith('.config.js') ||
            fileName.endsWith('.config.ts') ||
            fileName === 'dockerfile' ||
            fileName === 'docker-compose.yml' ||
            fileName === 'docker-compose.yaml'
        ) {
            result.configuration.push(relativePath);
            continue;
        }

        // Backend files: Java and common server-side languages
        if (
            extension === '.java' ||
            extension === '.py' ||
            extension === '.go' ||
            extension === '.rs' ||
            extension === '.php'
        ) {
            result.backend.push(relativePath);
            continue;
        }

        // Frontend files
        if (
            extension === '.jsx' ||
            extension === '.tsx' ||
            extension === '.css' ||
            extension === '.scss' ||
            extension === '.html' ||
            extension === '.vue' ||
            extension === '.svelte' ||
            extension === '.svg' ||
            extension === '.png' ||
            extension === '.jpg' ||
            extension === '.jpeg' ||
            extension === '.webp'
        ) {
            result.frontend.push(relativePath);
            continue;
        }

        // JavaScript and TypeScript files need path context.
        if (extension === '.js' || extension === '.ts') {
            if (
                /(^|\/)(frontend|client)\//.test(normalizedPath) ||
                normalizedPath.includes('/src/components/') ||
                normalizedPath.includes('/src/pages/') ||
                normalizedPath.includes('/src/services/') ||
                normalizedPath.includes('/src/hooks/') ||
                normalizedPath.includes('/src/utils/')
            ) {
                result.frontend.push(relativePath);
            } else if (
                /(^|\/)(backend|server)\//.test(normalizedPath)
            ) {
                result.backend.push(relativePath);
            } else {
                result.other.push(relativePath);
            }

            continue;
        }

        result.other.push(relativePath);
    }

    return result;
}