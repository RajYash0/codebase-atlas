# Codebase Atlas architecture (v0.0.7)

```
                    ┌───────────────────────────── VS Code ─────────────────────────────┐
 extension.ts ─────▶│ integration/   vscodeFileSystem · analysis · universalCommands      │
 api-explorer/ ────▶│ api-explorer/  panel · commands · ApiDiscoveryService · requests    │
                    └───────────────┬────────────────────────────────────────────────────┘
                                    │ WorkspaceFileSystem (the only door to the disk)
 cli/atlas.ts ──────────────────────┤
                    ┌───────────────▼────────────────────────────────────────────────────┐
                    │ core/  (must not import "vscode" — enforced by ESLint)              │
                    │   engine ─ registry ─ FileIndex ─ merge ─ report                    │
                    │   adapters: detectors · dependency analyzers · import analyzers ·   │
                    │             API discovery providers                                 │
                    └─────────────────────────────────────────────────────────────────────┘
```

## Layers

| Layer | Location | May use `vscode`? | Responsibility |
|---|---|---|---|
| Normalized model | `src/core/model.ts` | no | Shared result types: projects, technologies, dependencies, import edges, warnings, capabilities, evidence |
| Contracts | `src/core/contracts.ts` | no | `ProjectDetector`, `DependencyAnalyzer`, `ImportAnalyzer`, `ApiDiscoveryProvider`, `AnalysisContext` |
| Registry | `src/core/registry.ts` | no | Deterministic adapter registration (sorted by id), duplicate-id rejection, capability listing |
| Engine | `src/core/engine.ts` | no | Indexing, ordering, error isolation, cancellation, progress, merging, source-based inference |
| Adapters | `src/core/detectors`, `dependencies`, `imports`, `api` | no | All technology-specific knowledge |
| File access | `src/core/fileIndex.ts`, `nodeFileSystem.ts` | no | One scan per analysis, ignore rules, size limits, secret-file exclusion |
| VS Code bridge | `src/integration/` | yes | Adapts the VS Code workspace to `WorkspaceFileSystem`; commands and progress UI |
| API Explorer | `src/api-explorer/` | UI only | v0.0.6 UI and request sending; discovery now runs through the core |
| CLI | `src/cli/atlas.ts` | no | `atlas scan\|deps\|api\|capabilities` on the same core |

Pure API files (`types.ts`, `openApiAdapter.ts`, `springBootParser.ts`, `springBootAdapter.ts`, `endpointMerger.ts`, `requests/*`) are also covered by the no-`vscode` lint rule.

## How an analysis runs

1. **Index**: list files once (ignored directories, real `.env` files and symlinks are never visited), sorted, capped (default 50,000).
2. **Detect**: every `ProjectDetector` runs in id order. Results are merged: the strongest status wins, evidence and provenance are combined.
3. **Infer from sources**: languages that appear only as source files become *weakly inferred* (if an adapter recognizes them) or *unsupported* (if none does).
4. **Dependencies**: each `DependencyAnalyzer` runs for the projects it supports.
5. **Imports** (optional): file-level import graph for the architecture view.
6. **API discovery**: each `ApiDiscoveryProvider` whose `appliesTo` is true runs; endpoints are merged with provenance (`mergeEndpoints`).

Every adapter call is isolated: an exception becomes a warning and a `failed` entry in `result.runs`; other adapters still run. Cancellation (an `AbortSignal`) is checked between and inside adapters; a cancelled analysis returns partial results with `cancelled: true`.

## Detection statuses

| Status | Meaning |
|---|---|
| `detected` | Declared directly: a dependency, manifest, plugin or config |
| `strongly-inferred` | Strong circumstantial evidence, nothing declares it (config file only, peer dependency, JVM build with no `.java` files) |
| `weakly-inferred` | Only file extensions; low confidence |
| `ambiguous` | Several explanations fit (for example both `pom.xml` and `build.gradle`); see `alternatives` |
| `unsupported` | Files exist but no adapter understands them |

Confidence (`high`/`medium`/`low`) keeps the meaning it has in the API Explorer.

## Decisions worth knowing

- **One detector interface for language and framework.** A separate `LanguageAdapter`/`FrameworkAdapter` split was not needed: a detector emits findings of any `kind`. Split them if an ecosystem needs it.
- **Runtime detection is untouched.** `src/runtime/runtimeDetector.ts` (v0.0.5) keeps its own detection. Moving it onto the core is a v0.0.8 candidate.
- **Legacy API classes remain.** `DiscoveryManager` still serves manual specification selection and its original workspace scan, which the new OpenAPI provider duplicates. Remove the scan in v0.0.8.
