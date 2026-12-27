# Codebase Atlas

**Navigate. Understand. Build.**

Codebase Atlas is a Visual Studio Code extension that helps you understand and
operate an unfamiliar codebase without leaving the editor: detect its
technologies, see how its parts depend on each other, run its processes, and
explore the HTTP APIs it exposes.

## Features

| Version | Feature | Commands |
|---|---|---|
| 0.0.1 | Workspace scanner | `Codebase Atlas: Scan Workspace` |
| 0.0.2 | Project structure detection (frontend, backend, config) | — |
| 0.0.3 | Dependency analysis between source files | `Codebase Atlas: Analyze Dependencies` |
| 0.0.4 | Interactive architecture graph | `Codebase Atlas: Show Architecture Graph` |
| 0.0.5 | Runtime manager: detect, start, stop and monitor processes | `Detect Runtimes`, `Start Runtime`, `Stop Runtime`, `Stop All Runtimes`, `Show Runtime Status`, `Show Runtime Logs`, `Runtime Dashboard` |
| 0.0.6 | API Explorer (below) | `Open API Explorer`, `Scan for APIs`, `Add API Specification`, `Show API Report` |
| 0.0.7 | **Universal Core** (below) | `Show Technologies & Capabilities`, `Show Package Dependencies`; `atlas` CLI |
| 0.0.8 | **Graph and Dashboard overhaul** (below) | `Show Architecture Graph`, `Runtime Dashboard` |

## Architecture Graph and Runtime Dashboard (v0.0.8)

**Architecture Graph.** Files are grouped by detected project (or by folder), so it
works for any layout, not only `frontend/` + `backend/`. Click a file to see what it
uses and what uses it, switch to transitive depth to see its blast radius, spot circular
dependencies, collapse groups, search with `/`, drag nodes, switch between layered and
force layouts, and export SVG or PNG. Shortcuts: `/` search, `F` fit, `L` layout,
`C` cycles only, `O` open, `Esc` clear.

**Runtime Dashboard.** Detects npm/yarn/pnpm/bun, Deno, Spring Boot, Quarkus, Micronaut,
Django, FastAPI, Flask, Go, Rust, ASP.NET Core, Docker Compose, Rails and Laravel
projects. Start, stop and restart them from one place with live, searchable,
colour-aware logs. Add anything else with `codebase-atlas.runtime.customRuntimes`:

```json
"codebase-atlas.runtime.customRuntimes": [
  { "name": "worker", "command": "python worker.py --port 9000", "cwd": "services/worker", "url": "http://localhost:9000", "type": "backend" }
]
```

Everything runs locally; custom runtimes are only used in trusted workspaces.

## Universal Core (v0.0.7)

v0.0.7 moves analysis out of VS Code-specific code and into a **Universal Core**
(`src/core`) built from adapters. It does **not** add support for every language:
it adds the architecture that lets support grow one adapter at a time, and it is
explicit about what is and is not understood. See
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) and
[docs/ADAPTERS.md](docs/ADAPTERS.md).

- **Projects and monorepos**: every manifest defines a project; technologies are
  attributed to the project that uses them, not to the whole workspace.
- **Honest detection**: each finding is *detected*, *strongly inferred*,
  *weakly inferred*, *ambiguous* or *unsupported*, with the evidence behind it.
  For example, Kotlin files with no Kotlin adapter are listed as unsupported
  instead of being ignored.
- **Normalized results** for technologies, declared dependencies, file imports and
  API endpoints, with provenance and confidence.
- **Isolation**: a failing adapter becomes a warning; the rest still run.
  Analyses are cancellable and report progress.
- **Same engine, two front ends**: the extension and the `atlas` command line use
  one core. An ESLint rule keeps `vscode` out of it.

### What is supported

| Ecosystem | Detection | Declared dependencies | Import graph | API discovery |
|---|---|---|---|---|
| Node.js / npm (React, Next.js, Express, Vite, NestJS, Angular, Vue, TypeScript) | supported | supported (resolved versions from `package-lock.json`) | supported (relative imports) | — |
| Java (Maven, Gradle, Spring Boot, Spring Web) | supported | Maven: supported · Gradle: not yet | supported | Spring Boot: supported |
| OpenAPI 3.x (JSON/YAML) | supported | — | — | supported |
| Python (FastAPI, Flask, Django) | supported | experimental (`requirements*.txt`, `pyproject.toml`) | — | — |
| Go | detection only | experimental (`go.mod`) | — | — |
| Rust, C#, PHP, Ruby | detection only (manifest) | — | — | — |
| Kotlin, Swift, Scala, Dart, C/C++ and others | reported as **unsupported** | — | — | — |

"Detection only" means Atlas knows a project exists and where; it does not analyze it.
Express, NestJS, FastAPI, Flask, Django and ASP.NET **API discovery** are not
implemented yet; the provider contract exists so they can be added without changing
the engine or the API Explorer.

Dependency analysis reports what manifests **declare**. It never computes
transitive graphs: the only `transitive` entries are those `go.mod` itself marks
`// indirect`.

### Command line

```bash
npm run compile
node out/cli/atlas.js scan  path/to/repo [--json]
node out/cli/atlas.js deps  path/to/repo [--imports] [--json]
node out/cli/atlas.js api   path/to/repo [--json]
node out/cli/atlas.js capabilities [--json]
```

This is a minimal entry point, not the polished CLI. `atlas graph` and
`atlas runtime` are not available yet.

## API Explorer (v0.0.6)

Open it with **Codebase Atlas: Open API Explorer**. Atlas scans the workspace
and lists every endpoint it can find, grouped by source.

**What it discovers**

- **OpenAPI 3.x** documents (JSON or YAML), including several in one workspace.
  Parameters, request bodies, responses and local `$ref`s are read. Swagger 2.0
  and malformed files are reported as warnings and never stop the scan.
  Documents that Atlas does not find can be added with **Add API Specification**.
- **Spring Boot** controllers in Java source: `@RestController` and
  `@Controller`, class-level and method-level `@RequestMapping`,
  `@GetMapping`/`@PostMapping`/`@PutMapping`/`@PatchMapping`/`@DeleteMapping`,
  `path`/`value` and positional forms, multiple paths and methods. Controller
  and handler paths are combined (every combination).

**What you can do**

- Filter by text and HTTP method; open any endpoint's detail view.
- See parameters, request body and response definitions.
- Jump to the exact file and line that defines an endpoint.
- See where a route came from and how sure Atlas is (see below).
- **Try it**: build a request (base URL, path and query parameters, headers,
  body), send it, and inspect status, headers, body and timing.

**Confidence and provenance**

Spring discovery is static source parsing, not Java semantic analysis. Each
endpoint carries a confidence level and the reason when it is not high:

- *High*: literal paths and an explicit HTTP method on a REST controller.
- *Low*: a path built from a constant or expression Atlas cannot resolve, a
  mapping with no declared HTTP method, or a plain `@Controller` handler without
  `@ResponseBody` (it may render a view).

When an OpenAPI document and Java source describe the same route, Atlas shows it
once, keeps the specification's details, lists the source location as
corroboration and marks it high confidence. This is a static match; it does not
prove the running server exposes the route. Specifications that declare a
`servers` base path are not yet matched against controllers that omit it.

**Safety of request sending**

- Nothing is ever sent automatically. Requests are sent only when you press
  **Send request**.
- `DELETE` requests, and any request to a non-local host, require a
  confirmation dialog that explains why.
- Requests are blocked in untrusted workspaces.
- Redirects are not followed, so credentials are never forwarded to another host.
- Credential-bearing response headers (`Set-Cookie`, tokens, …) are redacted in
  the display. Headers, bodies and tokens are kept in memory only and are never
  logged or saved; error messages never include the URL or headers.
- The API Explorer never reads `.env` files and never adds credentials for you.
- Credentials in the URL (`user:pass@host`) are rejected; use a header.
- Responses are cut off at 1 MB.

## Extension Settings

- `codebase-atlas.apiExplorer.defaultBaseUrl` — base URL pre-filled in *Try it*
  (default `http://localhost:8080`).
- `codebase-atlas.apiExplorer.requestTimeoutSeconds` — request timeout, 1–300
  seconds (default 30).

## Requirements

- VS Code 1.140 or newer.
- A workspace folder. Analysis indexes up to 50,000 files (ignoring `node_modules`,
  `.git`, build output and similar), skips files over 1 MB, and never lists or reads
  real `.env` files. Spring discovery scans up to 5,000 `.java` files; OpenAPI
  discovery up to 2,000 JSON/YAML files.

## Not yet implemented

API discovery for Express, NestJS, FastAPI, Flask, Django and ASP.NET; Gradle dependency parsing; matching frontend calls to backend routes
(the contracts exist in `src/api-explorer/flow/`); database or environment
inspection; local-AI assistance.

## Development

```bash
npm install
npm run compile
npm run lint
npm test          # runs inside a VS Code test host
```

Press `F5` to launch an Extension Development Host.
