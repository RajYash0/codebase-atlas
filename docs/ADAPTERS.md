# Writing an adapter

An adapter is a plain object that implements one contract from `src/core/contracts.ts`. It reads files through `context.files` (a `FileIndex`), returns normalized data, and never imports `vscode`.

## Rules every adapter follows

- **Unique id**: lower-case letters, digits, `.` and `-`. Registration fails on duplicates.
- **Declare capabilities** honestly: `supported` (implemented and tested), `experimental` (works but heuristic or lightly tested), `detection-only`.
- **Evidence, not guesses**: a detector reports `detected` only for something declared. A generic file is at most a weak signal. Report uncertainty with the weaker statuses.
- **Never execute project code.** Parse text only.
- **Respect `context.signal`**: check `signal.aborted` inside loops.
- **Do not invent data**: no transitive dependencies from a direct-only manifest, no resolved versions without a lockfile or exact pin.
- **Throwing is allowed**; the engine records it as a failed run and continues. Prefer returning a warning for expected problems such as an unreadable manifest.

## Example: detect Rails

```ts
import { dirname } from "../fileIndex";
import type { ProjectDetector } from "../contracts";

export const railsDetector: ProjectDetector = {
    id: "rails-detector",
    displayName: "Ruby on Rails",
    capabilities: [{ technology: "rails", capability: "detection", level: "experimental" }],

    async detect(context) {
        const technologies = [];

        for (const gemfile of context.files.withName("Gemfile")) {
            const text = await context.files.readText(gemfile);

            if (text && /^\s*gem\s+['"]rails['"]/m.test(text)) {
                technologies.push({
                    id: "rails", name: "Ruby on Rails", kind: "framework" as const,
                    status: "detected" as const, confidence: "high" as const,
                    projectRoot: dirname(gemfile),
                    evidence: [{ kind: "dependency" as const, file: gemfile, detail: "gem 'rails'" }],
                    detectedBy: [this.id],
                });
            }
        }

        return { projects: [], technologies, warnings: [] };
    },
};
```

Register it in `src/core/defaultRegistry.ts`:

```ts
.registerDetector(railsDetector)
```

## Other contracts

| Contract | Implement when | Existing examples |
|---|---|---|
| `ProjectDetector` | You can recognize projects/technologies from manifests or config | `detectors/nodeDetector.ts`, `javaDetector.ts` |
| `DependencyAnalyzer` | A manifest declares dependencies (`supports(project)` selects projects) | `dependencies/npmDependencies.ts`, `goDependencies.ts` |
| `ImportAnalyzer` | You can resolve file-to-file imports | `imports/jsImports.ts` |
| `ApiDiscoveryProvider` | You can find HTTP endpoints; return `ApiDiscoveryResult` with `source` set on every endpoint | `api/springBootProvider.ts`, `api/openApiProvider.ts` |

API providers return the existing `ApiEndpoint` model, so the API Explorer shows their endpoints without UI changes. Use `confidence` and `notes` for uncertainty, and set `source.filePath`/`line` so users can navigate to the definition.

## Testing an adapter

Use the in-memory file system for small cases and a directory under `src/test/fixtures/universal/` for realistic ones:

```ts
const result = await new AnalysisEngine(createDefaultRegistry()).analyze({
    fileSystem: createMemoryFileSystem({ Gemfile: "gem 'rails'" }),
    include: { dependencies: false, imports: false, api: false },
});
```

Cover at least: a positive case, a near-miss that must not match, a malformed manifest, and failure isolation.
