/**
 * Source file extensions mapped to language technology ids. Used only to
 * notice languages that no adapter understands (reported as unsupported)
 * and to weakly infer languages that have an adapter but no manifest.
 */
export const LANGUAGE_BY_EXTENSION: Readonly<Record<string, { id: string; name: string }>> = {
    ".java": { id: "java", name: "Java" },
    ".kt": { id: "kotlin", name: "Kotlin" },
    ".kts": { id: "kotlin", name: "Kotlin" },
    ".scala": { id: "scala", name: "Scala" },
    ".groovy": { id: "groovy", name: "Groovy" },
    ".js": { id: "javascript", name: "JavaScript" },
    ".jsx": { id: "javascript", name: "JavaScript" },
    ".mjs": { id: "javascript", name: "JavaScript" },
    ".cjs": { id: "javascript", name: "JavaScript" },
    ".ts": { id: "typescript", name: "TypeScript" },
    ".tsx": { id: "typescript", name: "TypeScript" },
    ".py": { id: "python", name: "Python" },
    ".go": { id: "go", name: "Go" },
    ".rs": { id: "rust", name: "Rust" },
    ".cs": { id: "csharp", name: "C#" },
    ".php": { id: "php", name: "PHP" },
    ".rb": { id: "ruby", name: "Ruby" },
    ".swift": { id: "swift", name: "Swift" },
    ".dart": { id: "dart", name: "Dart" },
    ".c": { id: "c", name: "C" },
    ".cpp": { id: "cpp", name: "C++" },
    ".cc": { id: "cpp", name: "C++" },
    ".ex": { id: "elixir", name: "Elixir" },
};
