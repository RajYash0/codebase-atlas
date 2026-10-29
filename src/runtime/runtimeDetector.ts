import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import type {
    RuntimeManagerKind,
    RuntimeProject,
    RuntimeType
} from './runtimeTypes';

const EXCLUDED_DIRECTORIES = new Set([
    '.git',
    '.next',
    '.vscode-test',
    '.yarn',
    'build',
    'coverage',
    'dist',
    'node_modules',
    'out',
    'target',
    'vendor'
]);

const MAX_SCAN_DEPTH = 5;

interface PackageJson {
    name?: string;
    scripts?: Record<string, string>;
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
    peerDependencies?: Record<string, string>;
}

interface DetectionContext {
    projects: RuntimeProject[];
    visitedDirectories: Set<string>;
}

interface DirectoryEntries {
    names: Set<string>;
    entries: import('node:fs').Dirent[];
}

function normalizeDirectory(directory: string): string {
    const resolved = path.resolve(directory);

    return process.platform === 'win32'
        ? resolved.toLowerCase()
        : resolved;
}

/**
 * Create a stable ID from the project directory and runtime manager.
 */
function createProjectId(
    directory: string,
    manager: RuntimeManagerKind
): string {
    return `${manager}:${normalizeDirectory(directory)}`;
}

/**
 * Read directory entries safely.
 */
async function readDirectory(
    directory: string
): Promise<DirectoryEntries | undefined> {
    try {
        const entries = await fs.readdir(directory, {
            withFileTypes: true
        });

        return {
            entries,
            names: new Set(entries.map(entry => entry.name))
        };
    } catch {
        return undefined;
    }
}

/**
 * Read and parse a package.json file.
 */
async function readPackageJson(
    directory: string
): Promise<PackageJson | undefined> {
    try {
        const content = await fs.readFile(
            path.join(directory, 'package.json'),
            'utf8'
        );

        const parsed: unknown = JSON.parse(content);

        if (
            typeof parsed !== 'object' ||
            parsed === null ||
            Array.isArray(parsed)
        ) {
            return undefined;
        }

        return parsed as PackageJson;
    } catch {
        return undefined;
    }
}

/**
 * Determine the likely application type from package dependencies.
 *
 * This is a heuristic: dependencies alone cannot always determine
 * the actual role of an application.
 */
function getPackageType(packageJson: PackageJson): RuntimeType {
    const dependencies = {
        ...packageJson.dependencies,
        ...packageJson.devDependencies,
        ...packageJson.peerDependencies
    };

    const hasFrontendDependency = [
        'vite',
        'next',
        'react',
        'react-scripts',
        'webpack-dev-server',
        '@angular/core',
        '@angular/cli',
        'vue',
        'nuxt',
        'svelte',
        '@sveltejs/kit'
    ].some(name => Boolean(dependencies[name]));

    const hasBackendDependency = [
        'express',
        'fastify',
        '@nestjs/core',
        'koa',
        'hapi',
        '@hapi/hapi'
    ].some(name => Boolean(dependencies[name]));

    if (hasFrontendDependency && !hasBackendDependency) {
        return 'frontend';
    }

    if (hasBackendDependency && !hasFrontendDependency) {
        return 'backend';
    }

    return 'unknown';
}

/**
 * Select a startup script.
 *
 * Prefer "dev", then "start". The script must contain a non-empty
 * command rather than merely being declared.
 */
function getNpmStartScript(
    packageJson: PackageJson
): string | undefined {
    const scripts = packageJson.scripts ?? {};

    for (const candidate of ['dev', 'start']) {
        const command = scripts[candidate];

        if (
            typeof command === 'string' &&
            command.trim().length > 0
        ) {
            return candidate;
        }
    }

    return undefined;
}

/**
 * Construct a runnable npm project.
 */
function createNpmProject(
    directory: string,
    packageJson: PackageJson
): RuntimeProject | undefined {
    const script = getNpmStartScript(packageJson);

    if (!script) {
        return undefined;
    }

    const absoluteDirectory = path.resolve(directory);

    return {
        id: createProjectId(absoluteDirectory, 'npm'),
        name: packageJson.name?.trim() ||
            path.basename(absoluteDirectory),
        type: getPackageType(packageJson),
        manager: 'npm',
        directory: absoluteDirectory,
        startCommand: {
            executable: process.platform === 'win32'
                ? 'npm.cmd'
                : 'npm',
            args: ['run', script],
            cwd: absoluteDirectory
        }
    };
}

/**
 * Check whether a file exists.
 */
async function fileExists(filePath: string): Promise<boolean> {
    try {
        const stats = await fs.stat(filePath);
        return stats.isFile();
    } catch {
        return false;
    }
}

/**
 * Select a local Maven or Gradle wrapper when available.
 *
 * Otherwise, use the corresponding system executable.
 */
async function findBuildExecutable(
    directory: string,
    wrapperNames: string[],
    systemExecutable: string
): Promise<string> {
    for (const wrapperName of wrapperNames) {
        const wrapperPath = path.join(directory, wrapperName);

        if (await fileExists(wrapperPath)) {
            return wrapperPath;
        }
    }

    return systemExecutable;
}

/**
 * Determine whether a Maven project appears to use Spring Boot.
 *
 * This checks for Spring Boot references in pom.xml. It is a
 * practical heuristic rather than a complete Maven model parser.
 */
async function isSpringBootMavenProject(
    directory: string
): Promise<boolean> {
    try {
        const content = await fs.readFile(
            path.join(directory, 'pom.xml'),
            'utf8'
        );

        return /spring-boot(?:-starter-[\w-]+)?/.test(content);
    } catch {
        return false;
    }
}

/**
 * Detect a runnable Maven or Gradle Spring Boot project.
 */
async function detectJavaProject(
    directory: string,
    context: DetectionContext,
    directoryNames: Set<string>
): Promise<void> {
    const isMaven = directoryNames.has('pom.xml');

    const isGradle =
        directoryNames.has('build.gradle') ||
        directoryNames.has('build.gradle.kts');

    if (isMaven) {
        const isSpringBoot = await isSpringBootMavenProject(directory);

        if (!isSpringBoot) {
            return;
        }

        const executable = await findBuildExecutable(
            directory,
            process.platform === 'win32'
                ? ['mvnw.cmd', 'mvnw']
                : ['mvnw', 'mvnw.cmd'],
            process.platform === 'win32' ? 'mvn.cmd' : 'mvn'
        );

        context.projects.push(
            createJavaProject(directory, 'maven', executable)
        );

        return;
    }

    if (isGradle) {
        let buildFile: string;

        try {
            buildFile = await fs.readFile(
                path.join(
                    directory,
                    directoryNames.has('build.gradle')
                        ? 'build.gradle'
                        : 'build.gradle.kts'
                ),
                'utf8'
            );
        } catch {
            return;
        }

        if (!/spring-boot/i.test(buildFile)) {
            return;
        }

        const executable = await findBuildExecutable(
            directory,
            process.platform === 'win32'
                ? ['gradlew.bat', 'gradlew']
                : ['gradlew', 'gradlew.bat'],
            process.platform === 'win32' ? 'gradle.bat' : 'gradle'
        );

        context.projects.push(
            createJavaProject(directory, 'gradle', executable)
        );
    }
}

/**
 * Create a Java runtime project.
 */
function createJavaProject(
    directory: string,
    manager: 'maven' | 'gradle',
    executable: string
): RuntimeProject {
    const absoluteDirectory = path.resolve(directory);

    const args = manager === 'maven'
        ? ['spring-boot:run']
        : ['bootRun'];

    return {
        id: createProjectId(absoluteDirectory, manager),
        name: path.basename(absoluteDirectory),
        type: 'backend',
        manager,
        directory: absoluteDirectory,
        startCommand: {
            executable,
            args,
            cwd: absoluteDirectory
        }
    };
}

/**
 * Detect an npm project in a directory.
 */
async function detectPackageProject(
    directory: string,
    context: DetectionContext
): Promise<void> {
    const packageJson = await readPackageJson(directory);

    if (!packageJson) {
        return;
    }

    const project = createNpmProject(directory, packageJson);

    if (project) {
        context.projects.push(project);
    }
}

/**
 * Scan a directory recursively for supported runtime projects.
 */
async function scanDirectory(
    directory: string,
    depth: number,
    context: DetectionContext
): Promise<void> {
    if (depth > MAX_SCAN_DEPTH) {
        return;
    }

    const normalized = normalizeDirectory(directory);

    if (context.visitedDirectories.has(normalized)) {
        return;
    }

    context.visitedDirectories.add(normalized);

    const directoryContents = await readDirectory(directory);

    if (!directoryContents) {
        return;
    }

    const { entries, names } = directoryContents;

    await Promise.all([
        detectPackageProject(directory, context),
        detectJavaProject(directory, context, names)
    ]);

    const childDirectories = entries.filter(entry =>
        entry.isDirectory() &&
        !entry.isSymbolicLink() &&
        !EXCLUDED_DIRECTORIES.has(entry.name.toLowerCase())
    );

    await Promise.all(
        childDirectories.map(entry =>
            scanDirectory(
                path.join(directory, entry.name),
                depth + 1,
                context
            )
        )
    );
}

/**
 * Detect supported runnable projects inside a workspace.
 *
 * Currently supports:
 * - npm projects with a non-empty "dev" or "start" script
 * - Spring Boot projects using Maven
 * - Spring Boot projects using Gradle
 *
 * The scan is recursive and limited to MAX_SCAN_DEPTH.
 */
export async function detectRuntimeProjects(
    workspaceRoot: string
): Promise<RuntimeProject[]> {
    const root = path.resolve(workspaceRoot);

    let rootStats: import('node:fs').Stats;

    try {
        rootStats = await fs.stat(root);
    } catch {
        return [];
    }

    if (!rootStats.isDirectory()) {
        return [];
    }

    const context: DetectionContext = {
        projects: [],
        visitedDirectories: new Set<string>()
    };

    await scanDirectory(root, 0, context);

    // Remove duplicate detections while preserving discovery order.
    const uniqueProjects = new Map<string, RuntimeProject>();

    for (const project of context.projects) {
        if (!uniqueProjects.has(project.id)) {
            uniqueProjects.set(project.id, project);
        }
    }

    return [...uniqueProjects.values()];
}

