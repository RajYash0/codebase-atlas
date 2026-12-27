import * as assert from "node:assert/strict";

import { buildGraphModel } from "../graph/graphModel";

const edge = (source: string, target: string) => ({ source, target, type: "javascript-import" });

const projects = [
    { id: "node:.", name: "root", ecosystem: "node", root: "." },
    { id: "node:web", name: "web", ecosystem: "node", root: "web" },
    { id: "java:api", name: "api", ecosystem: "java", root: "api" },
];

suite("buildGraphModel", () => {
    test("groups files by the deepest project root", () => {
        const model = buildGraphModel(
            [edge("web/src/a.ts", "web/src/b.ts"), edge("api/src/A.java", "api/src/B.java"), edge("tools/x.js", "web/src/a.ts")],
            projects,
            "demo",
        );

        const group = (id: string) => model.nodes.find(node => node.id === id)?.group;

        assert.equal(group("web/src/a.ts"), "project:node:web");
        assert.equal(group("api/src/A.java"), "project:java:api");
        assert.equal(group("tools/x.js"), "project:node:.");
        assert.deepEqual(model.groups.project.map(g => g.name).sort(), ["api", "root", "web"]);
    });

    test("falls back to the top-level folder when no project matches", () => {
        const model = buildGraphModel([edge("scripts/a.js", "scripts/b.js"), edge("top.js", "scripts/a.js")], [], "demo");

        assert.deepEqual(model.groups.project.map(g => g.name).sort(), ["(workspace)", "scripts"]);
    });

    test("finds circular dependencies and marks their edges", () => {
        const model = buildGraphModel(
            [edge("a.js", "b.js"), edge("b.js", "c.js"), edge("c.js", "a.js"), edge("c.js", "d.js")],
            [],
            "demo",
        );

        assert.equal(model.stats.cycles, 1);
        assert.equal(model.stats.cyclicFiles, 3);
        assert.deepEqual(model.cycles[0], ["a.js", "b.js", "c.js"]);
        assert.deepEqual(
            model.edges.filter(e => e.inCycle).map(e => `${e.source}>${e.target}`).sort(),
            ["a.js>b.js", "b.js>c.js", "c.js>a.js"],
        );
        assert.equal(model.nodes.find(n => n.id === "d.js")?.inCycle, false);
    });

    test("computes degrees, hubs, entry points and chain length; drops duplicates and self edges", () => {
        const model = buildGraphModel(
            [edge("m.js", "a.js"), edge("m.js", "a.js"), edge("a.js", "a.js"), edge("a.js", "b.js"), edge("m.js", "b.js"), edge("x\\y.js", "b.js")],
            [],
            "demo",
        );

        assert.equal(model.stats.edges, 4);
        assert.equal(model.stats.hubs[0].id, "b.js");
        assert.equal(model.stats.hubs[0].dependents, 3);
        assert.equal(model.stats.entryPoints, 2);
        assert.equal(model.stats.longestChain, 3);
        assert.ok(model.nodes.some(n => n.id === "x/y.js"));
    });

    test("handles an empty graph and large chains without recursion limits", () => {
        assert.equal(buildGraphModel([], [], "empty").stats.nodes, 0);

        const chain = Array.from({ length: 20000 }, (_, i) => edge(`f${i}.js`, `f${i + 1}.js`));
        assert.equal(buildGraphModel(chain, [], "chain").stats.longestChain, 20001);
    });
});
