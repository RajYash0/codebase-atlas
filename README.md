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
| 0.0.6 | **API Explorer** (below) | `Open API Explorer`, `Scan for APIs`, `Add API Specification`, `Show API Report` |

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
- A workspace folder. Spring discovery scans up to 5,000 `.java` files and
  skips files over 1 MB; OpenAPI discovery scans up to 2,000 JSON/YAML files.

## Not yet implemented

Express, FastAPI and Next.js discovery; matching frontend calls to backend routes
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
