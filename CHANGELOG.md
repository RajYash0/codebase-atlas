# Change Log

All notable changes to the "codebase-atlas" extension will be documented in this file.

Check [Keep a Changelog](http://keepachangelog.com/) for recommendations on how to structure this file.

## [0.0.7] - Universal Core

### Added

- Universal Core (`src/core`): normalized model, adapter contracts, deterministic
  adapter registry, analysis engine with error isolation, cancellation and progress.
  Independent of VS Code (enforced by ESLint).
- Evidence-based technology detection with statuses detected / strongly inferred /
  weakly inferred / ambiguous / unsupported, per project, including monorepos.
  Detectors: Node.js (React, Next.js, Express, Vite, NestJS, Angular, Vue,
  TypeScript), Java (Maven, Gradle, Spring Boot, Spring Web), Python (FastAPI,
  Flask, Django), and manifest-only detection for Go, Rust, C#, PHP and Ruby.
- Declared-dependency providers: npm (with lockfile versions), Maven, Python
  (`requirements*.txt`, `pyproject.toml`; experimental) and Go (`go.mod`; experimental).
- API discovery providers for OpenAPI and Spring Boot on the new
  `ApiDiscoveryProvider` contract.
- Commands: Show Technologies & Capabilities, Show Package Dependencies.
- Minimal `atlas` CLI (`scan`, `deps`, `api`, `capabilities`) on the same core.
- Documentation: `docs/ARCHITECTURE.md`, `docs/ADAPTERS.md`.

### Changed

- Technology detection, the file import graph and API discovery now run in the
  core. The scan report lists technologies with their detection status.
- `analyzeDependencies()` keeps its signature and output format; it is a thin
  wrapper over the core import analyzers. Its results were verified identical to
  the previous implementation on this repository (165 edges).
- File imports resolve Java imports by package path first, falling back to the
  earlier class-name match. Output is sorted for stable results.
- Multi-root workspaces: paths are prefixed with the folder name and each file is read from its own folder (the previous
  import analysis read every file from the first folder).
- API discovery cancellation uses an `AbortSignal`.

### Removed

- `springDiscovery.ts` (VS Code-bound Java scanner), replaced by the core
  Spring Boot provider with the same behavior and tests.

## [0.0.6] - API Explorer

### Added

- API Explorer webview: endpoint catalog grouped by source, text and method
  filters, endpoint detail (parameters, request body, responses), source
  navigation, discovery warnings, confidence indicators, rescan.
- Spring Boot discovery from Java source (`@RestController`, `@Controller`,
  `@RequestMapping` and the method-specific mapping annotations), with
  controller/handler path combination and uncertainty reporting for paths that
  cannot be resolved statically.
- Merging of OpenAPI and Spring results with provenance and route-level
  corroboration; duplicate routes are reported.
- "Try it" request sending with timeout, cancellation, confirmation for
  `DELETE` and non-local targets, workspace-trust enforcement, and credential
  redaction.
- Settings `codebase-atlas.apiExplorer.defaultBaseUrl` and
  `codebase-atlas.apiExplorer.requestTimeoutSeconds`.
- Commands: Open API Explorer, Scan for APIs, Add API Specification, Show API
  Report.
- Interfaces for future API flow mapping (`src/api-explorer/flow`).

### Fixed

- Spring parser: positional annotation values such as `@GetMapping("/x")` were
  read as empty paths, and `{...}` array arguments were mistaken for class or
  method boundaries, dropping controllers and handlers.
- OpenAPI endpoints now record their source file and line; previously specs
  that defined the same route were collapsed into one.

## [0.0.5]

- Runtime manager (stable baseline).

## [0.0.1] – [0.0.4]

- Workspace scanner, project structure detection, dependency analysis and architecture graph.