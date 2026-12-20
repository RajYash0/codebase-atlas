/**
 * Small, dependency-free manifest parsers shared by detectors and
 * dependency analyzers so each format is interpreted in exactly one place.
 * They are text parsers: project code is never executed.
 */

// ---------- package.json ----------

export interface PackageJson {
    name?: string;
    workspaces?: unknown;
    dependencies: Record<string, string>;
    devDependencies: Record<string, string>;
    peerDependencies: Record<string, string>;
    optionalDependencies: Record<string, string>;
}

function stringRecord(value: unknown): Record<string, string> {
    const result: Record<string, string> = {};

    if (typeof value === "object" && value !== null && !Array.isArray(value)) {
        for (const [key, entry] of Object.entries(value)) {
            if (typeof entry === "string") {
                result[key] = entry;
            }
        }
    }

    return result;
}

/** Returns undefined for invalid JSON or a non-object document. */
export function parsePackageJson(text: string): PackageJson | undefined {
    let document: unknown;

    try {
        document = JSON.parse(text);
    } catch {
        return undefined;
    }

    if (typeof document !== "object" || document === null || Array.isArray(document)) {
        return undefined;
    }

    const record = document as Record<string, unknown>;

    return {
        name: typeof record.name === "string" ? record.name : undefined,
        workspaces: record.workspaces,
        dependencies: stringRecord(record.dependencies),
        devDependencies: stringRecord(record.devDependencies),
        peerDependencies: stringRecord(record.peerDependencies),
        optionalDependencies: stringRecord(record.optionalDependencies),
    };
}

/** Resolved versions from package-lock.json (lockfile v1, v2 and v3). */
export function parsePackageLockVersions(text: string): Map<string, string> {
    const versions = new Map<string, string>();

    try {
        const lock = JSON.parse(text) as {
            packages?: Record<string, { version?: unknown }>;
            dependencies?: Record<string, { version?: unknown }>;
        };

        for (const [key, entry] of Object.entries(lock.packages ?? {})) {
            const prefix = "node_modules/";

            // Only top-level installs; nested copies belong to other packages.
            if (key.startsWith(prefix) && !key.slice(prefix.length).includes("node_modules/")) {
                if (typeof entry.version === "string") {
                    versions.set(key.slice(prefix.length), entry.version);
                }
            }
        }

        for (const [name, entry] of Object.entries(lock.dependencies ?? {})) {
            if (!versions.has(name) && typeof entry.version === "string") {
                versions.set(name, entry.version);
            }
        }
    } catch {
        // An unreadable lockfile only means no resolved versions.
    }

    return versions;
}

// ---------- Maven pom.xml ----------

export interface PomDependency {
    groupId: string;
    artifactId: string;
    version?: string;
    scope?: string;
    optional: boolean;
}

export interface Pom {
    groupId?: string;
    artifactId?: string;
    parent?: { groupId: string; artifactId: string; version?: string };
    dependencies: PomDependency[];
    /** groupId:artifactId of build plugins. */
    plugins: string[];
    modules: string[];
    properties: Record<string, string>;
}

function tag(block: string, name: string): string | undefined {
    const match = new RegExp(`<${name}>\\s*([^<]*?)\\s*</${name}>`).exec(block);
    return match ? match[1] : undefined;
}

function blocks(text: string, name: string): string[] {
    return [...text.matchAll(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`, "g"))].map(
        match => match[1],
    );
}

/** Regex-based pom reader. Returns undefined when no <project> element exists. */
export function parsePom(source: string): Pom | undefined {
    const text = source.replace(/<!--[\s\S]*?-->/g, "");

    if (!/<project[\s>]/.test(text)) {
        return undefined;
    }

    // Remove sections whose dependencies are not the project's own.
    const withoutManagement = text.replace(
        /<dependencyManagement>[\s\S]*?<\/dependencyManagement>/g,
        "",
    );
    const buildSections = blocks(withoutManagement, "build");
    const withoutPluginsAndProfiles = withoutManagement
        .replace(/<build>[\s\S]*?<\/build>/g, "")
        .replace(/<profiles>[\s\S]*?<\/profiles>/g, "");

    const properties: Record<string, string> = {};

    for (const section of blocks(text, "properties")) {
        for (const match of section.matchAll(/<([\w.-]+)>\s*([^<]*?)\s*<\/\1>/g)) {
            properties[match[1]] = match[2];
        }
    }

    const parentBlock = blocks(withoutPluginsAndProfiles, "parent")[0];
    const withoutParent = parentBlock
        ? withoutPluginsAndProfiles.replace(/<parent>[\s\S]*?<\/parent>/, "")
        : withoutPluginsAndProfiles;

    const dependencies: PomDependency[] = blocks(withoutParent, "dependency").flatMap(block => {
        const groupId = tag(block, "groupId");
        const artifactId = tag(block, "artifactId");

        return groupId && artifactId
            ? [{
                groupId,
                artifactId,
                version: tag(block, "version"),
                scope: tag(block, "scope"),
                optional: tag(block, "optional") === "true",
            }]
            : [];
    });

    const plugins = buildSections.flatMap(section =>
        blocks(section, "plugin").flatMap(block => {
            const groupId = tag(block, "groupId") ?? "org.apache.maven.plugins";
            const artifactId = tag(block, "artifactId");
            return artifactId ? [`${groupId}:${artifactId}`] : [];
        }),
    );

    // Top-level coordinates are those outside <parent> and <dependencies>.
    const header = withoutParent.replace(/<dependencies>[\s\S]*?<\/dependencies>/g, "");

    return {
        groupId: tag(header, "groupId"),
        artifactId: tag(header, "artifactId"),
        parent: parentBlock
            ? {
                groupId: tag(parentBlock, "groupId") ?? "",
                artifactId: tag(parentBlock, "artifactId") ?? "",
                version: tag(parentBlock, "version"),
            }
            : undefined,
        dependencies,
        plugins,
        modules: blocks(text, "module").map(module => module.trim()),
        properties,
    };
}

// ---------- Gradle ----------

/** Strips // and /* *\/ comments so commented-out lines do not count. */
export function stripGradleComments(text: string): string {
    return text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

// ---------- Python ----------

export interface PythonRequirement {
    name: string;
    /** Normalized per PEP 503: lower-case, runs of -_. become "-". */
    normalizedName: string;
    requirement?: string;
    group: "runtime" | "dev" | "optional";
}

export function normalizePythonName(name: string): string {
    return name.toLowerCase().replace(/[-_.]+/g, "-");
}

function parseRequirementSpec(
    spec: string,
    group: PythonRequirement["group"],
): PythonRequirement | undefined {
    const cleaned = spec.split(";")[0].split("#")[0].trim();
    const match = /^([A-Za-z0-9][A-Za-z0-9._-]*)\s*(?:\[[^\]]*\])?\s*(.*)$/.exec(cleaned);

    if (!match) {
        return undefined;
    }

    const requirement = match[2].replace(/^\(|\)$/g, "").trim();

    return {
        name: match[1],
        normalizedName: normalizePythonName(match[1]),
        requirement: requirement || undefined,
        group,
    };
}

export function parseRequirementsTxt(
    text: string,
    group: PythonRequirement["group"] = "runtime",
): { requirements: PythonRequirement[]; skipped: number } {
    const requirements: PythonRequirement[] = [];
    let skipped = 0;

    for (const raw of text.split(/\r?\n/)) {
        const line = raw.trim();

        if (line === "" || line.startsWith("#")) {
            continue;
        }

        // Options (-r, -e, --index-url) and direct URLs/paths are not named packages.
        if (line.startsWith("-") || /^(git\+|https?:|\.|\/)/.test(line)) {
            skipped++;
            continue;
        }

        const parsed = parseRequirementSpec(line, group);

        if (parsed) {
            requirements.push(parsed);
        } else {
            skipped++;
        }
    }

    return { requirements, skipped };
}

function tomlStringArray(body: string): string[] {
    return [...body.matchAll(/"([^"]*)"|'([^']*)'/g)].map(match => match[1] ?? match[2]);
}

/** Reads PEP 621 and Poetry dependency tables from pyproject.toml. */
export function parsePyproject(text: string): PythonRequirement[] {
    const requirements: PythonRequirement[] = [];

    const add = (specs: string[], group: PythonRequirement["group"]): void => {
        for (const spec of specs) {
            const parsed = parseRequirementSpec(spec, group);

            if (parsed) {
                requirements.push(parsed);
            }
        }
    };

    // [project] dependencies = [ ... ]
    const projectSection = /^\[project\]\s*$([\s\S]*?)(?=^\[|\s*$(?![\s\S]))/m.exec(text);

    if (projectSection) {
        const deps = /^dependencies\s*=\s*\[([\s\S]*?)\]/m.exec(projectSection[1]);

        if (deps) {
            add(tomlStringArray(deps[1]), "runtime");
        }
    }

    // [project.optional-dependencies] group = [ ... ]
    const optional = /^\[project\.optional-dependencies\]\s*$([\s\S]*?)(?=^\[|(?![\s\S]))/m.exec(text);

    if (optional) {
        for (const group of optional[1].matchAll(/^[\w.-]+\s*=\s*\[([\s\S]*?)\]/gm)) {
            add(tomlStringArray(group[1]), "optional");
        }
    }

    // [tool.poetry.dependencies] and [tool.poetry.group.<name>.dependencies]
    const poetry = /^\[tool\.poetry(\.group\.[\w-]+)?\.dependencies\]\s*$([\s\S]*?)(?=^\[|(?![\s\S]))/gm;

    for (const section of text.matchAll(poetry)) {
        const group = section[1] ? "dev" : "runtime";

        for (const line of section[2].split(/\r?\n/)) {
            const entry = /^([A-Za-z0-9][A-Za-z0-9._-]*)\s*=\s*(.+)$/.exec(line.trim());

            if (entry && entry[1].toLowerCase() !== "python") {
                const version = /^["']([^"']*)["']/.exec(entry[2].trim());
                requirements.push({
                    name: entry[1],
                    normalizedName: normalizePythonName(entry[1]),
                    requirement: version ? version[1] : undefined,
                    group,
                });
            }
        }
    }

    return requirements;
}

// ---------- Go ----------

export interface GoRequirement {
    module: string;
    version: string;
    indirect: boolean;
}

export function parseGoMod(text: string): { module?: string; requirements: GoRequirement[] } {
    const clean = text.replace(/\/\*[\s\S]*?\*\//g, "");
    const requirements: GoRequirement[] = [];

    const readLine = (line: string): void => {
        const match = /^\s*([^\s]+)\s+(v[^\s]+)\s*(\/\/\s*indirect)?/.exec(line);

        if (match) {
            requirements.push({ module: match[1], version: match[2], indirect: Boolean(match[3]) });
        }
    };

    for (const block of clean.matchAll(/^require\s*\(([\s\S]*?)^\)/gm)) {
        block[1].split(/\r?\n/).forEach(readLine);
    }

    for (const single of clean.matchAll(/^require\s+([^(\n][^\n]*)$/gm)) {
        readLine(single[1]);
    }

    return { module: /^module\s+(\S+)/m.exec(clean)?.[1], requirements };
}
