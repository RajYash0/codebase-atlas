# Change Log

All notable changes to the "codebase-atlas" extension will be documented in this file.

Check [Keep a Changelog](http://keepachangelog.com/) for recommendations on how to structure this file.

## [0.0.8] - Architecture Graph and Runtime Dashboard overhaul

### Architecture Graph

- Files are grouped by the projects the universal core detects (any language or
  monorepo layout) instead of the hard-coded `frontend/` and `backend/` folders.
  A **Projects / Folders** switch regroups the same graph by directory.
- Click a file to trace what it imports and what imports it; **Transitive**
  depth shows the full chain and a **blast radius** (how many files are affected
  if it changes). **Isolate** shows only that neighbourhood.
- Circular dependencies are detected (strongly connected components), highlighted
  in red and summarised; **Cycles only** filters to them.
- Collapse a group into a single node (aggregated links with counts), hide
  groups, **Collapse all / Expand all**. Large workspaces open collapsed.
- Search (`/`), details side panel (open, reveal, copy path), insight bar with
  most depended-on files, minimap, zoom to cursor, drag nodes, keyboard shortcuts.
- Layered layout with crossing reduction (left-to-right or top-to-bottom) and a
  force-directed layout with group clustering.
- Export the graph as SVG or PNG. Refresh re-analyses without closing the panel.
- Multi-root workspaces open the right folder; the webview has a strict CSP.

### Runtime Dashboard

- Detection now covers npm, yarn, pnpm and bun (lockfile or `packageManager`),
  Deno, Spring Boot, Quarkus and Micronaut (Maven/Gradle), Django, FastAPI and
  Flask (using a local virtual environment when present), Go (including `cmd/*`),
  Rust, ASP.NET Core, Docker Compose, Rails and Laravel. Maven aggregator POMs are
  no longer offered as runnable.
- New setting `codebase-atlas.runtime.customRuntimes` for anything else
  (trusted workspaces only; commands run without a shell).
- New: Restart, uptime, restart count, the exact command (copy as `cd ... &&`),
  reveal folder, "Start all" starts servers before clients.
- Redesigned UI: clickable status tiles, runtime filter, status pills, cards with
  framework and manager badges.
- Log viewer: ANSI colours, per-runtime and per-stream filters, search with
  highlighting, error/warning levels, timestamps and wrap toggles, auto-scroll
  that pauses when you scroll up, copy and save visible lines, 5000-line buffer.
- The runtime list refreshes when manifests change; log traffic is batched.

### Internal

- `src/graph/graphModel.ts` (pure, unit-tested) builds the graph model.
- Webview scripts and styles moved to `media/graph` and `media/dashboard`.
- New unit tests for the graph model, the runtime detector and command parsing.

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