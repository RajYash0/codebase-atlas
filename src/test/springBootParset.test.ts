import * as assert from "node:assert/strict";
import { parseSpringBootSource } from "../api-explorer/discovery/springBootParser";


suite("SpringBootParser", () => {

    test("parses a single class-level mapping", () => {
        const source = `
            @RestController
            @RequestMapping("/api/tasks")
            public class TaskController {
            }
        `;

        const result = parseSpringBootSource(source);

        assert.equal(result.length, 1);
        assert.deepEqual(result[0].basePaths, ["/api/tasks"]);
    });

    test("parses multiple class-level paths", () => {
        const source = `
            @RestController
            @RequestMapping(path = {
                "/api/tasks",
                "/api/v1/tasks"
            })
            public class TaskController {
            }
        `;

        const result = parseSpringBootSource(source);

        assert.deepEqual(
            result[0].basePaths,
            ["/api/tasks", "/api/v1/tasks"]
        );
    });

    test("parses a single method-level mapping", () => {
        const source = `
            @RestController
            @RequestMapping("/api/tasks")
            public class TaskController {

                @GetMapping("/{id}")
                public Task getTaskById() {
                    return null;
                }
            }
        `;

        const result = parseSpringBootSource(source);
        const handler = result[0].handlers[0];

        assert.equal(handler.handlerName, "getTaskById");
        assert.deepEqual(handler.methods, ["GET"]);
        assert.deepEqual(handler.paths, ["/{id}"]);
    });

    test("parses multiple method-level paths", () => {
        const source = `
            @RestController
            public class TaskController {

                @GetMapping({"/search", "/filter"})
                public Task searchTasks() {
                    return null;
                }
            }
        `;

        const result = parseSpringBootSource(source);

        assert.deepEqual(
            result[0].handlers[0].paths,
            ["/search", "/filter"]
        );
    });

    test("parses multiple HTTP methods in RequestMapping", () => {
        const source = `
            @RestController
            public class TaskController {

                @RequestMapping(
                    path = {"/search", "/filter"},
                    method = {
                        RequestMethod.GET,
                        RequestMethod.POST
                    }
                )
                public Task searchTasks() {
                    return null;
                }
            }
        `;

        const result = parseSpringBootSource(source);

        assert.deepEqual(
            result[0].handlers[0].methods,
            ["GET", "POST"]
        );

        assert.deepEqual(
            result[0].handlers[0].paths,
            ["/search", "/filter"]
        );
    });

    test("supports combined class-level and method-level paths", () => {
        const source = `
            @RestController
            @RequestMapping({"/api/tasks", "/api/v1/tasks"})
            public class TaskController {

                @GetMapping({"/{id}", "/by-id/{id}"})
                public Task getTask() {
                    return null;
                }
            }
        `;

        const result = parseSpringBootSource(source);

        assert.deepEqual(
            result[0].basePaths,
            ["/api/tasks", "/api/v1/tasks"]
        );

        assert.deepEqual(
            result[0].handlers[0].paths,
            ["/{id}", "/by-id/{id}"]
        );
    });

    test("supports value as an alias for path", () => {
        const source = `
            @RestController
            @RequestMapping(value = "/api/tasks")
            public class TaskController {

                @PostMapping(value = "/create")
                public Task createTask() {
                    return null;
                }
            }
        `;

        const result = parseSpringBootSource(source);

        assert.deepEqual(
            result[0].basePaths,
            ["/api/tasks"]
        );

        assert.deepEqual(
            result[0].handlers[0].paths,
            ["/create"]
        );
    });

    test("parses multiline annotations", () => {
        const source = `
            @RestController
            @RequestMapping(
                path = "/api/tasks"
            )
            public class TaskController {

                @RequestMapping(
                    path = "/search",
                    method = {
                        RequestMethod.GET,
                        RequestMethod.POST
                    }
                )
                public Task searchTasks() {
                    return null;
                }
            }
        `;

        const result = parseSpringBootSource(source);

        assert.deepEqual(
            result[0].handlers[0].methods,
            ["GET", "POST"]
        );
    });

    test("ignores annotation-like text inside comments and strings", () => {
        const source = `
            // @GetMapping("/fake-comment")
            @RestController
            @RequestMapping("/api/tasks")
            public class TaskController {

                String example = "@PostMapping(\\"/fake-string\\")";

                /*
                 * @DeleteMapping("/fake-block")
                 */

                @GetMapping("/real")
                public Task getTask() {
                    return null;
                }
            }
        `;

        const result = parseSpringBootSource(source);

        assert.equal(result.length, 1);
        assert.equal(result[0].handlers.length, 1);

        assert.deepEqual(
            result[0].handlers[0].paths,
            ["/real"]
        );
    });

    test("removes duplicate paths and HTTP methods", () => {
        const source = `
            @RestController
            public class TaskController {

                @RequestMapping(
                    path = {"/search", "/search"},
                    method = {
                        RequestMethod.GET,
                        RequestMethod.GET
                    }
                )
                public Task searchTasks() {
                    return null;
                }
            }
        `;

        const result = parseSpringBootSource(source);

        assert.deepEqual(
            result[0].handlers[0].paths,
            ["/search"]
        );

        assert.deepEqual(
            result[0].handlers[0].methods,
            ["GET"]
        );
    });

    test("treats mappings without a path as an empty path", () => {
        const source = `
            @RestController
            public class TaskController {

                @GetMapping
                public Task listTasks() {
                    return null;
                }

                @PostMapping(produces = "application/json")
                public Task createTask() {
                    return null;
                }
            }
        `;

        const handlers = parseSpringBootSource(source)[0].handlers;

        assert.equal(handlers.length, 2);
        assert.deepEqual(handlers[0].paths, [""]);
        assert.deepEqual(handlers[1].paths, [""]);
        assert.deepEqual(handlers[1].methods, ["POST"]);
    });

    test("finds controllers and handlers after array-valued annotations", () => {
        const source = `
            @RestController
            @RequestMapping({"/a", "/b"})
            public class FirstController {
                @GetMapping({"/x", "/y"})
                public String one() { return ""; }

                @DeleteMapping("/z")
                public void two() {}
            }

            @RestController
            public class SecondController {
                @GetMapping("/s")
                public String three() { return ""; }
            }
        `;

        const result = parseSpringBootSource(source);

        assert.equal(result.length, 2);
        assert.equal(result[0].handlers.length, 2);
        assert.deepEqual(result[0].handlers[1].methods, ["DELETE"]);
        assert.deepEqual(result[1].handlers[0].paths, ["/s"]);
    });

    test("records controller kind, class line and @ResponseBody", () => {
        const source = `
            @Controller
            @ResponseBody
            public class PageController {
                @GetMapping("/a")
                public String a() { return ""; }
            }
        `;

        const controller = parseSpringBootSource(source)[0];

        assert.equal(controller.kind, "mvc");
        assert.equal(controller.responseBody, true);
        assert.equal(controller.line, 4);
        assert.equal(controller.handlers[0].responseBody, false);
    });

    test("flags paths that are constants rather than string literals", () => {
        const source = `
            @RestController
            @RequestMapping(Paths.BASE)
            public class C {
                @GetMapping({"/ok", Paths.OTHER})
                public String a() { return ""; }

                @PostMapping("/literal")
                public String b() { return ""; }
            }
        `;

        const controller = parseSpringBootSource(source)[0];

        assert.equal(controller.basePathsUnresolved, true);
        assert.equal(controller.handlers[0].pathsUnresolved, true);
        assert.deepEqual(controller.handlers[0].paths, ["/ok"]);
        assert.equal(controller.handlers[1].pathsUnresolved, false);
    });

});
