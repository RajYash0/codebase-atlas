import * as assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

import { formatCommandLine, platformExecutable, splitCommandLine } from "../runtime/commandLine";
import { createConfiguredRuntimes, detectRuntimeProjects } from "../runtime/runtimeDetector";

async function workspace(files: Record<string, string>): Promise<string> {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "atlas-runtime-"));

    for (const [relative, content] of Object.entries(files)) {
        const target = path.join(root, ...relative.split("/"));
        await fs.mkdir(path.dirname(target), { recursive: true });
        await fs.writeFile(target, content);
    }

    return root;
}

const summary = (projects: Awaited<ReturnType<typeof detectRuntimeProjects>>) =>
    projects.map(p => `${p.name}|${p.manager}|${p.type}|${p.framework ?? ""}|${p.startCommand.executable} ${p.startCommand.args.join(" ")}`);

suite("splitCommandLine", () => {
    test("splits words and honours quotes", () => {
        assert.deepEqual(splitCommandLine(`npm run "my script" --flag='a b'`), ["npm", "run", "my script", "--flag=a b"]);
        assert.deepEqual(splitCommandLine("   "), []);
        assert.deepEqual(splitCommandLine(`echo ""`), ["echo", ""]);
    });

    test("rejects an unterminated quote", () => {
        assert.throws(() => splitCommandLine(`echo "oops`));
    });

    test("formats commands for display", () => {
        assert.equal(formatCommandLine({ executable: "npm.cmd", args: ["run", "dev"], cwd: "/x" }), "npm run dev");
        assert.equal(formatCommandLine({ executable: "/p/mvnw", args: ["-Dfoo=a b"], cwd: "/x" }), 'mvnw "-Dfoo=a b"');
        assert.equal(platformExecutable("npm", "win32"), "npm.cmd");
        assert.equal(platformExecutable("npm", "linux"), "npm");
        assert.equal(platformExecutable("go", "win32"), "go");
    });
});

suite("detectRuntimeProjects", () => {
    test("detects the supported ecosystems", async () => {
        const root = await workspace({
            "web/package.json": JSON.stringify({ name: "web", scripts: { dev: "vite" }, devDependencies: { vite: "^5" } }),
            "web/pnpm-lock.yaml": "",
            "api/package.json": JSON.stringify({ name: "api", scripts: { start: "node server.js" }, dependencies: { express: "^4" } }),
            "api/yarn.lock": "",
            "spring/pom.xml": "<project><parent><artifactId>spring-boot-starter-parent</artifactId></parent></project>",
            "quarkus/pom.xml": "<project><build><plugin>quarkus-maven-plugin</plugin></build></project>",
            "agg/pom.xml": "<project><packaging>pom</packaging><modules><module>a</module></modules><parent>spring-boot-starter-parent</parent></project>",
            "py/requirements.txt": "fastapi\nuvicorn\n",
            "py/src/main.py": "from fastapi import FastAPI\napi = FastAPI()\n",
            "dj/requirements.txt": "django\n",
            "dj/manage.py": "import django\n",
            "fl/pyproject.toml": "dependencies = ['flask']\n",
            "fl/app.py": "from flask import Flask\napp = Flask(__name__)\n",
            "goapp/go.mod": "module example.com/hello\n",
            "goapp/main.go": "package main\nfunc main() {}\n",
            "multi/go.mod": "module example.com/multi\n",
            "multi/cmd/a/main.go": "package main\n",
            "multi/cmd/b/main.go": "package main\n",
            "rs/Cargo.toml": "[package]\nname = \"rs-api\"\n[dependencies]\naxum = \"0.7\"\n",
            "rs/src/main.rs": "fn main() {}\n",
            "dn/Api.csproj": "<Project Sdk=\"Microsoft.NET.Sdk.Web\"></Project>",
            "compose/docker-compose.yml": "services:\n  db:\n    image: postgres\n",
            "rails/Gemfile": "gem 'rails'\n",
            "rails/config.ru": "",
            "rails/bin/rails": "",
            "lara/artisan": "",
            "lara/composer.json": "{\"require\":{\"laravel/framework\":\"^11\"}}",
            "den/deno.json": "{ // comment\n \"tasks\": { \"dev\": \"deno run main.ts\" } }",
            "ignored/node_modules/x/package.json": JSON.stringify({ scripts: { start: "x" } }),
            "lib/package.json": JSON.stringify({ name: "lib", scripts: { build: "tsc" } }),
        });

        const found = summary(await detectRuntimeProjects(root, { platform: "linux" }));

        const expected = [
            "api|yarn|backend|Express|yarn run start",
            "a|go|backend|Go|go run ./cmd/a",
            "b|go|backend|Go|go run ./cmd/b",
            "compose (compose)|docker|infrastructure|Docker Compose|docker compose up",
            "den|deno|unknown|Deno|deno task dev",
            "dj|python|backend|Django|python3 manage.py runserver",
            "dn".replace("dn", "Api") + "|dotnet|backend|ASP.NET Core|dotnet run",
            "fl|python|backend|Flask|python3 -m flask --app app:app run --debug",
            "hello|go|backend|Go|go run .",
            "lara|php|backend|Laravel|php artisan serve",
            "py|python|backend|FastAPI|python3 -m uvicorn src.main:api --reload",
            "quarkus|maven|backend|Quarkus|mvn quarkus:dev",
            "rails|ruby|backend|Rails|ruby bin/rails server",
            "rs-api|cargo|backend|Rust|cargo run",
            "spring|maven|backend|Spring Boot|mvn spring-boot:run",
            "web|pnpm|frontend|Vite|pnpm run dev",
        ];

        assert.deepEqual([...found].sort(), [...expected].sort());
    });

    test("uses Windows shims and local virtual environments", async () => {
        const root = await workspace({
            "web/package.json": JSON.stringify({ name: "web", scripts: { dev: "vite" } }),
            "py/requirements.txt": "flask\n",
            "py/app.py": "app = Flask(__name__)\n",
            "py/.venv/Scripts/python.exe": "",
        });

        const found = await detectRuntimeProjects(root, { platform: "win32" });
        const web = found.find(p => p.name === "web");
        const py = found.find(p => p.name === "py");

        assert.equal(web?.startCommand.executable, "npm.cmd");
        assert.ok(py?.startCommand.executable.endsWith(path.join(".venv", "Scripts", "python.exe")));
    });

    test("honours the depth limit and returns nothing for a missing folder", async () => {
        const root = await workspace({
            "a/b/c/package.json": JSON.stringify({ name: "deep", scripts: { dev: "x" } }),
        });

        assert.equal((await detectRuntimeProjects(root, { maxDepth: 1 })).length, 0);
        assert.equal((await detectRuntimeProjects(root, { maxDepth: 3 })).length, 1);
        assert.deepEqual(await detectRuntimeProjects(path.join(root, "nope")), []);
    });
});

suite("createConfiguredRuntimes", () => {
    const root = path.resolve("/tmp/ws");

    test("builds projects from valid entries", () => {
        const { projects, problems } = createConfiguredRuntimes(root, [
            { name: "worker", command: "python worker.py --mode 'fast run'", cwd: "services/worker", url: "http://localhost:9000/", type: "backend" },
        ], "linux");

        assert.deepEqual(problems, []);
        assert.equal(projects.length, 1);
        assert.equal(projects[0].manager, "custom");
        assert.equal(projects[0].source, "configured");
        assert.equal(projects[0].url, "http://localhost:9000");
        assert.deepEqual(projects[0].startCommand.args, ["worker.py", "--mode", "fast run"]);
        assert.equal(projects[0].startCommand.cwd, path.join(root, "services", "worker"));
    });

    test("reports invalid entries instead of throwing", () => {
        const { projects, problems } = createConfiguredRuntimes(root, [
            { command: "x" },
            { name: "no-command" },
            { name: "escape", command: "x", cwd: "../outside" },
            { name: "bad-url", command: "x", url: "ftp://nope" },
            { name: "quote", command: "echo \"oops" },
            "nonsense",
        ]);

        assert.equal(projects.length, 0);
        assert.equal(problems.length, 6);
        assert.equal(createConfiguredRuntimes(root, "x").problems.length, 1);
        assert.equal(createConfiguredRuntimes(root, undefined).problems.length, 0);
    });
});
