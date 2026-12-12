export interface ParsedSpringHandler {
    handlerName: string;
    methods: string[];
    paths: string[];
    line: number;
    /** True when the handler is annotated with @ResponseBody. */
    responseBody: boolean;
    /** True when a path attribute could not be resolved to string literals. */
    pathsUnresolved: boolean;
}

export interface ParsedSpringController {
    className: string;
    /** "rest" for @RestController, "mvc" for a plain @Controller. */
    kind: "rest" | "mvc";
    basePaths: string[];
    /** True when a class-level path could not be resolved to string literals. */
    basePathsUnresolved: boolean;
    /** True when the class is annotated with @ResponseBody. */
    responseBody: boolean;
    line: number;
    handlers: ParsedSpringHandler[];
}

interface Annotation {
    name: string;
    arguments: string;
    start: number;
    end: number;
}

interface Mapping {
    methods: string[];
    paths: string[];
    unresolved: boolean;
}

const MAPPING_METHODS: Record<string, string> = {
    GetMapping: "GET",
    PostMapping: "POST",
    PutMapping: "PUT",
    PatchMapping: "PATCH",
    DeleteMapping: "DELETE"
};

/**
 * Masks comments and string literals while preserving
 * character positions and line breaks.
 */
function maskJavaSource(source: string): string {
    const chars = source.split("");

    let state:
        | "normal"
        | "line-comment"
        | "block-comment"
        | "string"
        | "char" = "normal";

    for (let i = 0; i < chars.length; i++) {
        const current = source[i];
        const next = source[i + 1];

        if (state === "normal") {
            if (current === "/" && next === "/") {
                chars[i] = " ";
                chars[i + 1] = " ";
                state = "line-comment";
                i++;
                continue;
            }

            if (current === "/" && next === "*") {
                chars[i] = " ";
                chars[i + 1] = " ";
                state = "block-comment";
                i++;
                continue;
            }

            if (current === '"') {
                chars[i] = " ";
                state = "string";
                continue;
            }

            if (current === "'") {
                chars[i] = " ";
                state = "char";
                continue;
            }
        } else if (state === "line-comment") {
            if (current === "\n") {
                state = "normal";
            } else {
                chars[i] = " ";
            }
        } else if (state === "block-comment") {
            if (current === "*" && next === "/") {
                chars[i] = " ";
                chars[i + 1] = " ";
                i++;
                state = "normal";
            } else if (current !== "\n") {
                chars[i] = " ";
            }
        } else if (state === "string" || state === "char") {
            const closing = state === "string" ? '"' : "'";

            if (current === "\\") {
                chars[i] = " ";

                if (i + 1 < chars.length) {
                    if (source[i + 1] !== "\n") {
                        chars[i + 1] = " ";
                    }

                    i++;
                }

                continue;
            }

            if (current === closing) {
                chars[i] = " ";
                state = "normal";
            } else if (current !== "\n") {
                chars[i] = " ";
            }
        }
    }

    return chars.join("");
}

/**
 * Finds the matching closing delimiter.
 */
function findMatching(
    source: string,
    start: number,
    opening: string,
    closing: string
): number {
    let depth = 0;

    for (let i = start; i < source.length; i++) {
        if (source[i] === opening) {
            depth++;
        } else if (source[i] === closing) {
            depth--;

            if (depth === 0) {
                return i;
            }
        }
    }

    return -1;
}

/**
 * Splits annotation arguments by commas,
 * ignoring commas inside nested structures.
 */
function splitArguments(input: string): string[] {
    const result: string[] = [];

    let start = 0;
    let parentheses = 0;
    let braces = 0;
    let brackets = 0;

    for (let i = 0; i < input.length; i++) {
        const char = input[i];

        if (char === "("){
            parentheses++;
        } 
        if (char === ")"){
            parentheses--;
        }

        if (char === "{"){
            braces++;
        }
        if (char === "}"){
            braces--;
        }

        if (char === "["){
            brackets++;
        }
        if (char === "]"){
            brackets--;
        } 

        if (
            char === "," &&
            parentheses === 0 &&
            braces === 0 &&
            brackets === 0
        ) {
            result.push(input.slice(start, i).trim());
            start = i + 1;
        }
    }

    const last = input.slice(start).trim();

    if (last) {
        result.push(last);
    }

    return result;
}

/**
 * Extracts string values from Java annotation attributes.
 */
function extractStringValues(value: string): string[] {
    const cleaned = value.trim();

    if (!cleaned) {
        return [""];
    }

    const arrayMatch = cleaned.match(/^\{([\s\S]*)\}$/);

    if (arrayMatch) {
        return splitArguments(arrayMatch[1])
            .flatMap(extractStringValues);
    }

    const match = cleaned.match(/^"((?:\\.|[^"\\])*)"$/);

    if (!match) {
        return [];
    }

    return [
        match[1]
            .replace(/\\"/g, '"')
            .replace(/\\\\/g, "\\")
    ];
}

/**
 * Reads the string-literal entries of an annotation attribute value.
 * Entries that are not plain string literals (constants, concatenations)
 * are counted as unresolved rather than silently dropped.
 */
function readPathEntries(value: string): { paths: string[]; unresolved: boolean } {
    const cleaned = value.trim();
    const arrayMatch = cleaned.match(/^\{([\s\S]*)\}$/);
    const entries = arrayMatch ? splitArguments(arrayMatch[1]) : [cleaned];

    const paths: string[] = [];
    let unresolved = false;

    for (const entry of entries) {
        const values = extractStringValues(entry);

        if (values.length === 0) {
            unresolved = true;
        } else {
            paths.push(...values);
        }
    }

    return { paths: [...new Set(paths)], unresolved };
}

/**
 * Reads path/value attributes (or the positional shorthand) from an annotation.
 */
function extractPaths(
    annotationArguments: string,
    fallback = ""
): { paths: string[]; unresolved: boolean } {
    const attributes = splitArguments(annotationArguments);

    const pathAttribute = attributes.find(attribute =>
        /^(path|value)\s*=/.test(attribute)
    );

    if (pathAttribute) {
        return readPathEntries(
            pathAttribute.slice(pathAttribute.indexOf("=") + 1)
        );
    }

    // Positional shorthand: @GetMapping("/x") or @GetMapping({"/a", "/b"}).
    // Only the first argument may be positional, and it must not be a
    // named attribute such as produces = "...".
    const positional = attributes[0];

    if (
        positional !== undefined &&
        !/^[A-Za-z_$][\w$]*\s*=/.test(positional)
    ) {
        return readPathEntries(positional);
    }

    return { paths: [fallback], unresolved: false };
}

/**
 * Reads RequestMethod values from annotation arguments.
 */
function extractRequestMethods(
    annotationArguments: string
): string[] {
    const methodAttribute = splitArguments(annotationArguments)
        .find(attribute => /^method\s*=/.test(attribute));

    if (!methodAttribute) {
        return [];
    }

    const value = methodAttribute.slice(
        methodAttribute.indexOf("=") + 1
    );

    const matches = value.match(
        /RequestMethod\.(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)/g
    ) ?? [];

    return [...new Set(
        matches.map(match => match.split(".")[1])
    )];
}

/**
 * Extracts annotation declarations from masked Java source.
 * Supports annotations with and without arguments.
 */
function extractAnnotations(
    source: string,
    masked: string
): Annotation[] {
    const annotations: Annotation[] = [];

    const regex = /@([A-Za-z_$][\w$]*)/g;

    let match: RegExpExecArray | null;

    while ((match = regex.exec(masked)) !== null) {
        const name = match[1];

        let cursor = regex.lastIndex;

        while (/\s/.test(masked[cursor] ?? "")) {
            cursor++;
        }

        let argumentsText = "";
        let end = regex.lastIndex;

        if (masked[cursor] === "(") {
            const closing = findMatching(
                masked,
                cursor,
                "(",
                ")"
            );

            if (closing === -1) {
                continue;
            }

            argumentsText = source.slice(cursor + 1, closing);
            end = closing + 1;

            regex.lastIndex = end;
        }

        annotations.push({
            name,
            arguments: argumentsText,
            start: match.index,
            end
        });
    }

    return annotations;
}

/**
 * Converts a mapping annotation into paths and HTTP methods.
 */
function parseMapping(
    annotation: Annotation
): Mapping | undefined {
    const shorthandMethod = MAPPING_METHODS[annotation.name];

    if (
        !shorthandMethod &&
        annotation.name !== "RequestMapping"
    ) {
        return undefined;
    }

    const { paths, unresolved } = extractPaths(annotation.arguments);

    const methods = shorthandMethod
        ? [shorthandMethod]
        : extractRequestMethods(annotation.arguments);

    return {
        paths,
        methods,
        unresolved
    };
}

/**
 * Removes duplicate values.
 */
function unique(values: string[]): string[] {
    return [...new Set(values)];
}

/**
 * Returns the line number for a source position.
 */
function getLineNumber(
    source: string,
    position: number
): number {
    return source.slice(0, position).split("\n").length;
}

/**
 * Replaces annotation ranges with spaces, preserving positions and newlines.
 */
function blankRanges(text: string, ranges: Annotation[]): string {
    const chars = text.split("");

    for (const range of ranges) {
        for (let i = range.start; i < range.end && i < chars.length; i++) {
            if (chars[i] !== "\n") {
                chars[i] = " ";
            }
        }
    }

    return chars.join("");
}

/**
 * Parses Spring Boot REST controller declarations.
 */
export function parseSpringBootSource(
    source: string
): ParsedSpringController[] {
    const masked = maskJavaSource(source);

    const annotations = extractAnnotations(source, masked);

    // Copy of the masked source with annotation text blanked out, so braces
    // inside array arguments (e.g. {"/a", "/b"}) are not mistaken for
    // class or method boundaries.
    const structural = blankRanges(masked, annotations);

    const controllers: ParsedSpringController[] = [];

    const classRegex =
        /\bclass\s+([A-Za-z_$][\w$]*)[^{;]*\{/g;

    let classMatch: RegExpExecArray | null;

    while ((classMatch = classRegex.exec(structural)) !== null) {
        const className = classMatch[1];

        const classOpening = structural.indexOf(
            "{",
            classMatch.index
        );

        const classClosing = findMatching(
            structural,
            classOpening,
            "{",
            "}"
        );

        if (classClosing === -1) {
            continue;
        }

        // Identify all annotations belonging to this class.
        const preceding = structural.slice(0, classMatch.index);

        const declarationStart = Math.max(
            preceding.lastIndexOf(";"),
            preceding.lastIndexOf("}"),
            preceding.lastIndexOf("{")
        );

        const classPosition = classMatch.index;

        const classAnnotations = annotations.filter(annotation =>
            annotation.start > declarationStart &&
            annotation.end <= classPosition
        );

        const isRestController = classAnnotations.some(annotation =>
            annotation.name === "RestController"
        );

        const isController = isRestController || classAnnotations.some(
            annotation => annotation.name === "Controller"
        );

        if (!isController) {
            continue;
        }

        const classResponseBody = classAnnotations.some(annotation =>
            annotation.name === "ResponseBody"
        );

        // Extract class-level URL mappings.
        const baseMappings = classAnnotations
            .map(parseMapping)
            .filter((mapping): mapping is Mapping => !!mapping);

        const basePaths = unique(
            baseMappings.flatMap(mapping => mapping.paths)
        );

        const basePathsUnresolved = baseMappings.some(
            mapping => mapping.unresolved
        );

        const handlers: ParsedSpringHandler[] = [];

        const methodRegion = structural.slice(
            classOpening + 1,
            classClosing
        );

        const methodRegex =
            /(?:public|protected|private)\s+(?:static\s+)?(?:final\s+)?[\w.$<>\[\], ?]+\s+([A-Za-z_$][\w$]*)\s*\(/g;

        let methodMatch: RegExpExecArray | null;

        while ((methodMatch = methodRegex.exec(methodRegion)) !== null) {
            const absolutePosition =
                classOpening + 1 + methodMatch.index;

            const precedingMethod = structural.slice(
                classOpening + 1,
                absolutePosition
            );

            const lastBoundary = Math.max(
                precedingMethod.lastIndexOf(";"),
                precedingMethod.lastIndexOf("}"),
                precedingMethod.lastIndexOf("{")
            );

            const methodAnnotations = annotations.filter(annotation =>
                annotation.start > classOpening + 1 + lastBoundary &&
                annotation.end <= absolutePosition
            );

            const mappings = methodAnnotations
                .map(parseMapping)
                .filter((mapping): mapping is Mapping => !!mapping);

            if (mappings.length === 0) {
                continue;
            }

            const paths = unique(
                mappings.flatMap(mapping => mapping.paths)
            );

            const methods = unique(
                mappings.flatMap(mapping => mapping.methods)
            );

            handlers.push({
                handlerName: methodMatch[1],
                methods,
                paths: paths.length > 0 ? paths : [""],
                line: getLineNumber(source, absolutePosition),
                responseBody: methodAnnotations.some(annotation =>
                    annotation.name === "ResponseBody"
                ),
                pathsUnresolved: mappings.some(mapping => mapping.unresolved)
            });
        }

        controllers.push({
            className,
            kind: isRestController ? "rest" : "mvc",
            basePaths: basePaths.length > 0 ? basePaths : [""],
            basePathsUnresolved,
            responseBody: classResponseBody,
            line: getLineNumber(source, classMatch.index),
            handlers
        });

        // Skip the contents of this class during subsequent searches.
        classRegex.lastIndex = classClosing + 1;
    }

    return controllers;
}