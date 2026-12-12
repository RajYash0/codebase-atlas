import * as assert from "node:assert/strict";

import {
    discoverSpringEndpoints,
    joinRoutePaths,
    normalizePathTemplate,
} from "../api-explorer/discovery/springBootAdapter";

suite("SpringBootAdapter", () => {
    test("joins controller and handler paths", () => {
        assert.equal(joinRoutePaths("/api/tasks", "/{id}"), "/api/tasks/{id}");
        assert.equal(joinRoutePaths("api/tasks/", "list"), "/api/tasks/list");
        assert.equal(joinRoutePaths("", ""), "/");
        assert.equal(joinRoutePaths("/api", ""), "/api");
    });

    test("strips regular expressions from path variables", () => {
        assert.equal(normalizePathTemplate("/a/{id:\\d{3}}/b/{name}"), "/a/{id}/b/{name}");
    });

    test("combines every base path with every handler path", () => {
        const source = `
            @RestController
            @RequestMapping({"/api/tasks", "/api/v1/tasks"})
            public class TaskController {
                @GetMapping({"/{id}", "/by-id/{id}"})
                public Task getTask() { return null; }
            }
        `;

        const { endpoints } = discoverSpringEndpoints(source, "TaskController.java");

        assert.deepEqual(
            endpoints.map(e => `${e.method} ${e.path}`).sort(),
            [
                "GET /api/tasks/by-id/{id}",
                "GET /api/tasks/{id}",
                "GET /api/v1/tasks/by-id/{id}",
                "GET /api/v1/tasks/{id}",
            ],
        );
    });

    test("creates one endpoint per HTTP method with provenance", () => {
        const source = `
            @RestController
            public class TaskController {
                @RequestMapping(path = "/search", method = {RequestMethod.GET, RequestMethod.POST})
                public Task search() { return null; }
            }
        `;

        const { endpoints } = discoverSpringEndpoints(source, "src/TaskController.java");

        assert.equal(endpoints.length, 2);
        assert.deepEqual(endpoints.map(e => e.method).sort(), ["GET", "POST"]);

        for (const endpoint of endpoints) {
            assert.equal(endpoint.framework, "spring-boot");
            assert.equal(endpoint.discoverySource, "source-code");
            assert.equal(endpoint.confidence, "high");
            assert.equal(endpoint.source?.filePath, "src/TaskController.java");
            assert.equal(endpoint.source?.handlerName, "search");
            assert.ok((endpoint.source?.line ?? 0) > 0);
            assert.deepEqual(endpoint.tags, ["TaskController"]);
        }
    });

    test("extracts path parameters", () => {
        const source = `
            @RestController
            @RequestMapping("/users/{userId}")
            public class UserController {
                @GetMapping("/tasks/{taskId:\\\\d+}")
                public Task get() { return null; }
            }
        `;

        const { endpoints } = discoverSpringEndpoints(source, "U.java");

        assert.equal(endpoints[0].path, "/users/{userId}/tasks/{taskId}");
        assert.deepEqual(
            endpoints[0].parameters.map(p => [p.name, p.location, p.required]),
            [["userId", "path", true], ["taskId", "path", true]],
        );
    });

    test("lowers confidence when no HTTP method is declared", () => {
        const source = `
            @RestController
            public class C {
                @RequestMapping("/any")
                public String any() { return ""; }
            }
        `;

        const { endpoints } = discoverSpringEndpoints(source, "C.java");

        assert.equal(endpoints.length, 1);
        assert.equal(endpoints[0].confidence, "low");
        assert.match(endpoints[0].notes?.join(" ") ?? "", /No HTTP method/);
    });

    test("reports unresolved constant paths instead of hiding them", () => {
        const source = `
            @RestController
            public class C {
                @GetMapping(Paths.TASKS)
                public String tasks() { return ""; }
            }
        `;

        const { endpoints, warnings } = discoverSpringEndpoints(source, "C.java");

        assert.equal(endpoints[0].confidence, "low");
        assert.match(endpoints[0].notes?.join(" ") ?? "", /cannot resolve/);
        assert.equal(warnings.length, 1);
        assert.match(warnings[0], /C\.java:\d+/);
    });

    test("flags plain @Controller handlers without @ResponseBody", () => {
        const source = `
            @Controller
            public class PageController {
                @GetMapping("/home")
                public String home() { return "home"; }

                @ResponseBody
                @GetMapping("/data")
                public String data() { return ""; }
            }
        `;

        const { endpoints } = discoverSpringEndpoints(source, "P.java");
        const home = endpoints.find(e => e.path === "/home");
        const data = endpoints.find(e => e.path === "/data");

        assert.equal(home?.confidence, "low");
        assert.equal(data?.confidence, "high");
    });

    test("removes duplicate endpoints from repeated paths and methods", () => {
        const source = `
            @RestController
            public class C {
                @RequestMapping(path = {"/x", "/x"}, method = {RequestMethod.GET, RequestMethod.GET})
                public String x() { return ""; }
            }
        `;

        assert.equal(discoverSpringEndpoints(source, "C.java").endpoints.length, 1);
    });

    test("ignores classes that are not controllers", () => {
        const source = `
            @Service
            public class TaskService {
                @GetMapping("/not-an-endpoint")
                public String x() { return ""; }
            }
        `;

        assert.equal(discoverSpringEndpoints(source, "S.java").endpoints.length, 0);
    });
});
