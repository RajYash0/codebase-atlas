import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import { platformExecutable, splitCommandLine } from './commandLine';
import type {
    RuntimeManagerKind,
    RuntimeProject,
    RuntimeType
} from './runtimeTypes';

const EXCLUDED_DIRECTORIES = new Set([
    '.cache',
    '.git',
    '.gradle',
    '.idea',
    '.next',
    '.nuxt',
    '.svelte-kit',
    '.turbo',
    '.venv',
    '.vscode-test',
    '.yarn',
    '__pycache__',
    'build',
    'coverage',
    'dist',
    'node_modules',
    'obj',
    'out',
    'site-packages',
    'target',
    'vendor',
    'venv'
]);

const DEFAULT_MAX_SCAN_DEPTH = 5;

interface PackageJson {
    name?: string;
    scripts?: Record<string, string>;
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
    peerDependencies?: Record<string, string>;
    packageManager?: string;
}

interface DetectionContext {
    projects: RuntimeProject[];
    visitedDirectories: Set<string>;
    platform: NodeJS.Platform;
}

export interface DetectOptions {
    /** Maximum directory depth below the workspace root. */
    maxDepth?: number;
    /** Override for tests. */
    platform?: NodeJS.Platform;
}

// ----------------------------------------------------------------------
// File helpers
// ----------------------------------------------------------------------

function normalizeDirectory(directory: string): string {
    const resolved = path.resolve(directory);

    return process.platform === 'win32'
        ? resolved.toLowerCase()
        : resolved;
}

/** Stable ID from the project directory, runtime manager and variant. */
function createProjectId(
    directory: string,
    manager: RuntimeManagerKind,
    variant?: string
): string {
    return `${manager}:${normalizeDirectory(directory)}${variant ? `#${variant}` : ''}`;
}

async function readDirectory(
    directory: string
): Promise<{ entries: import('node:fs').Dirent[]; names: Set<string> } | undefined> {
    try {
        const entries = await fs.readdir(directory, { withFileTypes: true });

        return {
            entries,
            names: new Set(entries.map(entry => entry.name))
        };
    } catch {
        return undefined;
    }
}

async function readText(filePath: string): Promise<string | undefined> {
    try {
        return await fs.readFile(filePath, 'utf8');
    } catch {
        return undefined;
    }
}

async function fileExists(filePath: string): Promise<boolean> {
    try {
        return (await fs.stat(filePath)).isFile();
    } catch {
        return false;
    }
}

function parseJsonObject<T>(content: string | undefined): T | undefined {
    if (content === undefined) {
        return undefined;
    }

    try {
        const parsed: unknown = JSON.parse(content);

        return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
            ? parsed as T
            : undefined;
    } catch {
        return undefined;
    }
}

/** Removes // and block comments and trailing commas, leaving strings intact. */
function stripJsonComments(content: string): string {
    let result = '';
    let inString = false;

    for (let i = 0; i < content.length; i++) {
        const character = content[i];
        const next = content[i + 1];

        if (inString) {
            result += character;

            if (character === '\\') {
                result += next ?? '';
                i++;
            } else if (character === '"') {
                inString = false;
            }
        } else if (character === '"') {
            inString = true;
            result += character;
        } else if (character === '/' && next === '/') {
            while (i < content.length && content[i] !== '\n') {
                i++;
            }

            result += '\n';
        } else if (character === '/' && next === '*') {
            i += 2;

            while (i < content.length && !(content[i] === '*' && content[i + 1] === '/')) {
                i++;
            }

            i++;
        } else {
            result += character;
        }
    }

    return result.replace(/,(\s*[}\]])/g, '$1');
}

/** Tolerant parser for deno.jsonc (comments, trailing commas). */
function parseJsonc<T>(content: string | undefined): T | undefined {
    return content === undefined
        ? undefined
        : parseJsonObject<T>(stripJsonComments(content));
}

function makeProject(
    directory: string,
    manager: RuntimeManagerKind,
    details: {
        name: string;
        type: RuntimeType;
        executable: string;
        args: string[];
        framework?: string;
        variant?: string;
        cwd?: string;
    }
): RuntimeProject {
    const absoluteDirectory = path.resolve(directory);

    return {
        id: createProjectId(absoluteDirectory, manager, details.variant),
        name: details.name,
        type: details.type,
        manager,
        directory: absoluteDirectory,
        framework: details.framework,
        source: 'detected',
        startCommand: {
            executable: details.executable,
            args: details.args,
            cwd: path.resolve(details.cwd ?? absoluteDirectory)
        }
    };
}

// ----------------------------------------------------------------------
// Node.js family: npm, yarn, pnpm, bun
// ----------------------------------------------------------------------

const FRONTEND_DEPENDENCIES = [
    'vite', 'next', 'react', 'react-scripts', 'webpack-dev-server',
    '@angular/core', '@angular/cli', 'vue', 'nuxt', 'svelte',
    '@sveltejs/kit', 'astro', 'gatsby', 'solid-js', 'preact',
    '@remix-run/react', '@remix-run/dev'
];

const BACKEND_DEPENDENCIES = [
    'express', 'fastify', '@nestjs/core', 'koa', 'hapi', '@hapi/hapi',
    'hono', 'restify', '@adonisjs/core', '@apollo/server', 'apollo-server'
];

/** Ordered by how strongly the dependency identifies the framework. */
const NODE_FRAMEWORKS: Array<[string, string]> = [
    ['next', 'Next.js'],
    ['nuxt', 'Nuxt'],
    ['@sveltejs/kit', 'SvelteKit'],
    ['astro', 'Astro'],
    ['@remix-run/dev', 'Remix'],
    ['gatsby', 'Gatsby'],
    ['@angular/cli', 'Angular'],
    ['react-scripts', 'Create React App'],
    ['vite', 'Vite'],
    ['@nestjs/core', 'NestJS'],
    ['fastify', 'Fastify'],
    ['hono', 'Hono'],
    ['koa', 'Koa'],
    ['express', 'Express']
];

const NPM_SCRIPT_PRIORITY = ['dev', 'start', 'serve', 'start:dev', 'develop'];

/**
 * Determine the likely application type from package dependencies.
 *
 * This is a heuristic: dependencies alone cannot always determine
 * the actual role of an application.
 */
export function getPackageType(packageJson: PackageJson): RuntimeType {
    const dependencies = {
        ...packageJson.dependencies,
        ...packageJson.devDependencies,
        ...packageJson.peerDependencies
    };

    const hasFrontend = FRONTEND_DEPENDENCIES.some(name => Boolean(dependencies[name]));
    const hasBackend = BACKEND_DEPENDENCIES.some(name => Boolean(dependencies[name]));

    if (hasFrontend && !hasBackend) {
        return 'frontend';
    }

    if (hasBackend && !hasFrontend) {
        return 'backend';
    }

    if (!hasFrontend && !hasBackend) {
        // A plain "node server.js" / nodemon script is almost always a server.
        const scripts = Object.values(packageJson.scripts ?? {}).join('\n');

        if (/\b(nodemon|ts-node-dev|tsx watch)\b|\bnode\s+\S*(server|app|index)\S*/i.test(scripts)) {
            return 'backend';
        }
    }

    return 'unknown';
}

function getNodeFramework(packageJson: PackageJson): string | undefined {
    const dependencies = {
        ...packageJson.dependencies,
        ...packageJson.devDependencies
    };

    return NODE_FRAMEWORKS.find(([name]) => Boolean(dependencies[name]))?.[1];
}

function getNpmStartScript(packageJson: PackageJson): string | undefined {
    const scripts = packageJson.scripts ?? {};

    return NPM_SCRIPT_PRIORITY.find(candidate => {
        const command = scripts[candidate];

        return typeof command === 'string' && command.trim().length > 0;
    });
}

function detectNodePackageManager(
    names: Set<string>,
    packageJson: PackageJson
): 'npm' | 'yarn' | 'pnpm' | 'bun' {
    const declared = packageJson.packageManager?.split('@')[0];

    if (declared === 'pnpm' || declared === 'yarn' || declared === 'bun' || declared === 'npm') {
        return declared;
    }

    if (names.has('pnpm-lock.yaml')) {
        return 'pnpm';
    }

    if (names.has('yarn.lock')) {
        return 'yarn';
    }

    if (names.has('bun.lock') || names.has('bun.lockb')) {
        return 'bun';
    }

    return 'npm';
}

async function detectNodeProject(
    directory: string,
    names: Set<string>,
    context: DetectionContext
): Promise<void> {
    if (!names.has('package.json')) {
        return;
    }

    const packageJson = parseJsonObject<PackageJson>(
        await readText(path.join(directory, 'package.json'))
    );

    if (!packageJson) {
        return;
    }

    const script = getNpmStartScript(packageJson);

    if (!script) {
        return;
    }

    const manager = detectNodePackageManager(names, packageJson);

    context.projects.push(
        makeProject(directory, manager, {
            name: packageJson.name?.trim() || path.basename(path.resolve(directory)),
            type: getPackageType(packageJson),
            framework: getNodeFramework(packageJson),
            executable: platformExecutable(manager, context.platform),
            args: ['run', script]
        })
    );
}

// ----------------------------------------------------------------------
// Deno
// ----------------------------------------------------------------------

async function detectDenoProject(
    directory: string,
    names: Set<string>,
    context: DetectionContext
): Promise<void> {
    const file = names.has('deno.json') ? 'deno.json' : names.has('deno.jsonc') ? 'deno.jsonc' : undefined;

    if (!file) {
        return;
    }

    const config = parseJsonc<{ tasks?: Record<string, string> }>(
        await readText(path.join(directory, file))
    );

    const task = ['dev', 'start'].find(name => typeof config?.tasks?.[name] === 'string');

    if (!task) {
        return;
    }

    context.projects.push(
        makeProject(directory, 'deno', {
            name: path.basename(path.resolve(directory)),
            type: 'unknown',
            framework: 'Deno',
            executable: 'deno',
            args: ['task', task]
        })
    );
}

// ----------------------------------------------------------------------
// Java: Spring Boot, Quarkus, Micronaut
// ----------------------------------------------------------------------

/** Wrapper next to the project, otherwise the system executable. */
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

interface JavaFramework {
    name: string;
    mavenArgs: string[];
    gradleArgs: string[];
    mavenPattern: RegExp;
    gradlePattern: RegExp;
}

const JAVA_FRAMEWORKS: JavaFramework[] = [
    {
        name: 'Spring Boot',
        mavenArgs: ['spring-boot:run'],
        gradleArgs: ['bootRun'],
        mavenPattern: /spring-boot(?:-starter-[\w-]+)?/,
        gradlePattern: /spring-boot/i
    },
    {
        name: 'Quarkus',
        mavenArgs: ['quarkus:dev'],
        gradleArgs: ['quarkusDev'],
        mavenPattern: /quarkus-maven-plugin/,
        gradlePattern: /io\.quarkus/
    },
    {
        name: 'Micronaut',
        mavenArgs: ['mn:run'],
        gradleArgs: ['run'],
        mavenPattern: /micronaut-maven-plugin/,
        gradlePattern: /io\.micronaut\.application/
    }
];

async function detectJavaProject(
    directory: string,
    names: Set<string>,
    context: DetectionContext
): Promise<void> {
    const win = context.platform === 'win32';

    if (names.has('pom.xml')) {
        const pom = await readText(path.join(directory, 'pom.xml'));

        if (!pom) {
            return;
        }

        // An aggregator POM only lists modules; each module is detected itself.
        if (/<packaging>\s*pom\s*<\/packaging>/.test(pom) && /<modules>/.test(pom)) {
            return;
        }

        const framework = JAVA_FRAMEWORKS.find(candidate => candidate.mavenPattern.test(pom));

        if (!framework) {
            return;
        }

        const executable = await findBuildExecutable(
            directory,
            win ? ['mvnw.cmd', 'mvnw'] : ['mvnw', 'mvnw.cmd'],
            platformExecutable('mvn', context.platform)
        );

        context.projects.push(
            makeProject(directory, 'maven', {
                name: path.basename(path.resolve(directory)),
                type: 'backend',
                framework: framework.name,
                executable,
                args: framework.mavenArgs
            })
        );

        return;
    }

    const buildFileName = names.has('build.gradle')
        ? 'build.gradle'
        : names.has('build.gradle.kts')
            ? 'build.gradle.kts'
            : undefined;

    if (!buildFileName) {
        return;
    }

    const buildFile = await readText(path.join(directory, buildFileName));

    if (!buildFile) {
        return;
    }

    const framework = JAVA_FRAMEWORKS.find(candidate => candidate.gradlePattern.test(buildFile));

    if (!framework) {
        return;
    }

    const executable = await findBuildExecutable(
        directory,
        win ? ['gradlew.bat', 'gradlew'] : ['gradlew', 'gradlew.bat'],
        win ? 'gradle.bat' : 'gradle'
    );

    context.projects.push(
        makeProject(directory, 'gradle', {
            name: path.basename(path.resolve(directory)),
            type: 'backend',
            framework: framework.name,
            executable,
            args: framework.gradleArgs
        })
    );
}

// ----------------------------------------------------------------------
// Python: Django, FastAPI, Flask
// ----------------------------------------------------------------------

async function findPythonExecutable(
    directory: string,
    platform: NodeJS.Platform
): Promise<string> {
    const relative = platform === 'win32'
        ? ['Scripts', 'python.exe']
        : ['bin', 'python'];

    for (const environment of ['.venv', 'venv', 'env']) {
        const candidate = path.join(directory, environment, ...relative);

        if (await fileExists(candidate)) {
            return candidate;
        }
    }

    return platform === 'win32' ? 'python' : 'python3';
}

async function findPythonApp(
    directory: string,
    variable: RegExp,
    fallbackVariable: string
): Promise<string | undefined> {
    const candidates = [
        'main.py', 'app.py', 'server.py', 'api.py', 'wsgi.py', 'application.py',
        'app/main.py', 'src/main.py', 'src/app.py', 'app/app.py', 'app/__init__.py'
    ];

    for (const candidate of candidates) {
        const content = await readText(path.join(directory, ...candidate.split('/')));

        if (!content) {
            continue;
        }

        const match = content.match(variable);

        if (!match) {
            continue;
        }

        const moduleName = candidate
            .replace(/\/__init__\.py$/, '')
            .replace(/\.py$/, '')
            .split('/')
            .join('.');

        return `${moduleName}:${match[1] ?? fallbackVariable}`;
    }

    return undefined;
}

async function detectPythonProject(
    directory: string,
    names: Set<string>,
    context: DetectionContext
): Promise<void> {
    const manifests = ['requirements.txt', 'pyproject.toml', 'Pipfile', 'setup.py']
        .filter(name => names.has(name));

    if (manifests.length === 0 && !names.has('manage.py')) {
        return;
    }

    const manifestText = (await Promise.all(
        manifests.map(name => readText(path.join(directory, name)))
    )).join('\n').toLowerCase();

    const python = await findPythonExecutable(directory, context.platform);
    const name = path.basename(path.resolve(directory));

    if (names.has('manage.py')) {
        const manage = (await readText(path.join(directory, 'manage.py'))) ?? '';

        if (manifestText.includes('django') || /django/i.test(manage)) {
            context.projects.push(
                makeProject(directory, 'python', {
                    name, type: 'backend', framework: 'Django', variant: 'django',
                    executable: python, args: ['manage.py', 'runserver']
                })
            );

            return;
        }
    }

    if (manifestText.includes('fastapi')) {
        const target = await findPythonApp(directory, /^\s*(\w+)\s*(?::[^=\n]+)?=\s*FastAPI\(/m, 'app');

        if (target) {
            context.projects.push(
                makeProject(directory, 'python', {
                    name, type: 'backend', framework: 'FastAPI', variant: 'fastapi',
                    executable: python, args: ['-m', 'uvicorn', target, '--reload']
                })
            );

            return;
        }
    }

    if (manifestText.includes('flask')) {
        const target = await findPythonApp(directory, /^\s*(\w+)\s*=\s*Flask\(/m, 'app');

        if (target) {
            context.projects.push(
                makeProject(directory, 'python', {
                    name, type: 'backend', framework: 'Flask', variant: 'flask',
                    executable: python, args: ['-m', 'flask', '--app', target, 'run', '--debug']
                })
            );
        }
    }
}

// ----------------------------------------------------------------------
// Go, Rust, .NET
// ----------------------------------------------------------------------

async function isGoMainPackage(directory: string): Promise<boolean> {
    const content = await readText(path.join(directory, 'main.go'));

    return content !== undefined && /^package\s+main\b/m.test(content);
}

async function detectGoProject(
    directory: string,
    names: Set<string>,
    context: DetectionContext
): Promise<void> {
    if (!names.has('go.mod')) {
        return;
    }

    const modulePath = (await readText(path.join(directory, 'go.mod')))
        ?.match(/^module\s+(\S+)/m)?.[1];
    const baseName = modulePath ? modulePath.split('/').pop() as string : path.basename(path.resolve(directory));

    if (await isGoMainPackage(directory)) {
        context.projects.push(
            makeProject(directory, 'go', {
                name: baseName, type: 'backend', framework: 'Go',
                executable: 'go', args: ['run', '.']
            })
        );

        return;
    }

    // Conventional layout: one binary per directory under cmd/.
    const commands = await readDirectory(path.join(directory, 'cmd'));

    for (const entry of commands?.entries ?? []) {
        if (entry.isDirectory() && await isGoMainPackage(path.join(directory, 'cmd', entry.name))) {
            context.projects.push(
                makeProject(directory, 'go', {
                    name: entry.name, type: 'backend', framework: 'Go', variant: entry.name,
                    executable: 'go', args: ['run', `./cmd/${entry.name}`]
                })
            );
        }
    }
}

async function detectRustProject(
    directory: string,
    names: Set<string>,
    context: DetectionContext
): Promise<void> {
    if (!names.has('Cargo.toml')) {
        return;
    }

    const manifest = await readText(path.join(directory, 'Cargo.toml'));

    if (!manifest || !/^\[package\]/m.test(manifest)) {
        return;
    }

    const hasBinary =
        await fileExists(path.join(directory, 'src', 'main.rs')) ||
        /^\[\[bin\]\]/m.test(manifest);

    if (!hasBinary) {
        return;
    }

    const isServer = /^\s*(axum|actix-web|rocket|warp|poem|tide|salvo)\s*=/m.test(manifest);
    const packageName = manifest.match(/^\s*name\s*=\s*"([^"]+)"/m)?.[1];

    context.projects.push(
        makeProject(directory, 'cargo', {
            name: packageName ?? path.basename(path.resolve(directory)),
            type: isServer ? 'backend' : 'unknown',
            framework: 'Rust',
            executable: 'cargo',
            args: ['run']
        })
    );
}

async function detectDotnetProject(
    directory: string,
    names: Set<string>,
    context: DetectionContext
): Promise<void> {
    const projectFiles = [...names].filter(name => name.endsWith('.csproj')).sort();

    for (const file of projectFiles) {
        const content = await readText(path.join(directory, file));

        if (!content) {
            continue;
        }

        const isWeb = /Microsoft\.NET\.Sdk\.Web\b/.test(content);
        const isBlazorClient = /Microsoft\.NET\.Sdk\.BlazorWebAssembly/.test(content);

        if (!isWeb && !isBlazorClient) {
            continue;
        }

        context.projects.push(
            makeProject(directory, 'dotnet', {
                name: file.replace(/\.csproj$/, ''),
                type: isBlazorClient ? 'frontend' : 'backend',
                framework: isBlazorClient ? 'Blazor WebAssembly' : 'ASP.NET Core',
                variant: projectFiles.length > 1 ? file : undefined,
                executable: 'dotnet',
                args: projectFiles.length > 1 ? ['run', '--project', file] : ['run']
            })
        );

        return;
    }
}

// ----------------------------------------------------------------------
// Docker Compose, Rails, Laravel
// ----------------------------------------------------------------------

const COMPOSE_FILES = ['compose.yaml', 'compose.yml', 'docker-compose.yaml', 'docker-compose.yml'];

async function detectComposeProject(
    directory: string,
    names: Set<string>,
    context: DetectionContext
): Promise<void> {
    const file = COMPOSE_FILES.find(name => names.has(name));

    if (!file) {
        return;
    }

    const content = await readText(path.join(directory, file));

    if (!content || !/^services\s*:/m.test(content)) {
        return;
    }

    const base = path.basename(path.resolve(directory));

    context.projects.push(
        makeProject(directory, 'docker', {
            name: `${base} (compose)`,
            type: 'infrastructure',
            framework: 'Docker Compose',
            executable: 'docker',
            // Docker Compose finds these file names on its own.
            args: ['compose', 'up']
        })
    );
}

async function detectRubyProject(
    directory: string,
    names: Set<string>,
    context: DetectionContext
): Promise<void> {
    if (!names.has('Gemfile') || !names.has('config.ru')) {
        return;
    }

    const gemfile = await readText(path.join(directory, 'Gemfile'));

    if (!gemfile || !/^\s*gem\s+['"]rails['"]/m.test(gemfile)) {
        return;
    }

    if (!await fileExists(path.join(directory, 'bin', 'rails'))) {
        return;
    }

    context.projects.push(
        makeProject(directory, 'ruby', {
            name: path.basename(path.resolve(directory)),
            type: 'backend',
            framework: 'Rails',
            executable: 'ruby',
            args: ['bin/rails', 'server']
        })
    );
}

async function detectPhpProject(
    directory: string,
    names: Set<string>,
    context: DetectionContext
): Promise<void> {
    if (!names.has('artisan') || !names.has('composer.json')) {
        return;
    }

    const composer = await readText(path.join(directory, 'composer.json'));

    if (!composer || !composer.includes('laravel/framework')) {
        return;
    }

    context.projects.push(
        makeProject(directory, 'php', {
            name: path.basename(path.resolve(directory)),
            type: 'backend',
            framework: 'Laravel',
            executable: 'php',
            args: ['artisan', 'serve']
        })
    );
}

// ----------------------------------------------------------------------
// Scanning
// ----------------------------------------------------------------------

async function scanDirectory(
    directory: string,
    depth: number,
    maxDepth: number,
    context: DetectionContext
): Promise<void> {
    if (depth > maxDepth) {
        return;
    }

    const normalized = normalizeDirectory(directory);

    if (context.visitedDirectories.has(normalized)) {
        return;
    }

    context.visitedDirectories.add(normalized);

    const contents = await readDirectory(directory);

    if (!contents) {
        return;
    }

    const { entries, names } = contents;

    await Promise.all([
        detectNodeProject(directory, names, context),
        detectDenoProject(directory, names, context),
        detectJavaProject(directory, names, context),
        detectPythonProject(directory, names, context),
        detectGoProject(directory, names, context),
        detectRustProject(directory, names, context),
        detectDotnetProject(directory, names, context),
        detectComposeProject(directory, names, context),
        detectRubyProject(directory, names, context),
        detectPhpProject(directory, names, context)
    ]);

    const childDirectories = entries.filter(entry =>
        entry.isDirectory() &&
        !entry.isSymbolicLink() &&
        !EXCLUDED_DIRECTORIES.has(entry.name.toLowerCase())
    );

    await Promise.all(
        childDirectories.map(entry =>
            scanDirectory(path.join(directory, entry.name), depth + 1, maxDepth, context)
        )
    );
}

/**
 * Detect runnable projects inside a workspace.
 *
 * Supports Node.js (npm, yarn, pnpm, bun), Deno, Spring Boot, Quarkus and
 * Micronaut (Maven/Gradle), Django, FastAPI and Flask, Go, Rust, ASP.NET Core,
 * Docker Compose, Rails and Laravel. The scan is recursive and limited by
 * `maxDepth`. Results are sorted by location so the order is stable.
 */
export async function detectRuntimeProjects(
    workspaceRoot: string,
    options: DetectOptions = {}
): Promise<RuntimeProject[]> {
    const root = path.resolve(workspaceRoot);

    try {
        if (!(await fs.stat(root)).isDirectory()) {
            return [];
        }
    } catch {
        return [];
    }

    const context: DetectionContext = {
        projects: [],
        visitedDirectories: new Set<string>(),
        platform: options.platform ?? process.platform
    };

    await scanDirectory(root, 0, options.maxDepth ?? DEFAULT_MAX_SCAN_DEPTH, context);

    const unique = new Map<string, RuntimeProject>();

    for (const project of context.projects) {
        if (!unique.has(project.id)) {
            unique.set(project.id, project);
        }
    }

    return [...unique.values()].sort((a, b) =>
        a.directory.localeCompare(b.directory) || a.name.localeCompare(b.name)
    );
}

// ----------------------------------------------------------------------
// User-configured runtimes
// ----------------------------------------------------------------------

export interface ConfiguredRuntimes {
    projects: RuntimeProject[];
    /** Human-readable reasons why an entry was ignored. */
    problems: string[];
}

const RUNTIME_TYPES: RuntimeType[] = ['frontend', 'backend', 'infrastructure', 'unknown'];

function isInside(root: string, candidate: string): boolean {
    const relative = path.relative(root, candidate);

    return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

/**
 * Turns the `codebase-atlas.runtime.customRuntimes` setting into runtime
 * projects. The command line is split into arguments and never passed to a
 * shell. The working directory must stay inside the workspace.
 */
export function createConfiguredRuntimes(
    workspaceRoot: string,
    configured: unknown,
    platform: NodeJS.Platform = process.platform
): ConfiguredRuntimes {
    const result: ConfiguredRuntimes = { projects: [], problems: [] };

    if (configured === undefined || configured === null) {
        return result;
    }

    if (!Array.isArray(configured)) {
        result.problems.push('customRuntimes must be an array.');
        return result;
    }

    const root = path.resolve(workspaceRoot);

    configured.forEach((entry: unknown, index: number) => {
        const label = `customRuntimes[${index}]`;

        if (typeof entry !== 'object' || entry === null) {
            result.problems.push(`${label} must be an object.`);
            return;
        }

        const item = entry as Record<string, unknown>;
        const name = typeof item.name === 'string' ? item.name.trim() : '';
        const command = typeof item.command === 'string' ? item.command.trim() : '';

        if (!name) {
            result.problems.push(`${label} needs a "name".`);
            return;
        }

        if (!command) {
            result.problems.push(`${label} ("${name}") needs a "command".`);
            return;
        }

        let parts: string[];

        try {
            parts = splitCommandLine(command);
        } catch (error) {
            result.problems.push(
                `${label} ("${name}"): ${error instanceof Error ? error.message : String(error)}`
            );
            return;
        }

        const cwd = path.resolve(
            root,
            typeof item.cwd === 'string' && item.cwd.trim() ? item.cwd.trim() : '.'
        );

        if (!isInside(root, cwd)) {
            result.problems.push(`${label} ("${name}"): "cwd" must stay inside the workspace.`);
            return;
        }

        let url: string | undefined;

        if (typeof item.url === 'string' && item.url.trim()) {
            try {
                const parsed = new URL(item.url.trim());

                if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
                    throw new Error('not http(s)');
                }

                url = parsed.toString().replace(/\/$/, '');
            } catch {
                result.problems.push(`${label} ("${name}"): "url" must be an http(s) URL.`);
                return;
            }
        }

        const type = RUNTIME_TYPES.find(candidate => candidate === item.type) ?? 'unknown';

        result.projects.push({
            id: createProjectId(cwd, 'custom', name),
            name,
            type,
            manager: 'custom',
            directory: cwd,
            url,
            source: 'configured',
            startCommand: {
                executable: platformExecutable(parts[0], platform),
                args: parts.slice(1),
                cwd
            }
        });
    });

    return result;
}
