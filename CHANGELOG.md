# Change Log

All notable changes to the "codebase-atlas" extension will be documented in this file.

Check [Keep a Changelog](http://keepachangelog.com/) for recommendations on how to structure this file.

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