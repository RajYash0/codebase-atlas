import * as assert from "node:assert/strict";

import { AdapterRegistry, createDefaultRegistry } from "../../core";
import type { ProjectDetector } from "../../core";

function detector(id: string): ProjectDetector {
    return {
        id,
        displayName: id,
        capabilities: [{ technology: `${id}-tech`, capability: "detection", level: "experimental" }],
        detect: async () => ({ projects: [], technologies: [], warnings: [] }),
    };
}

suite("AdapterRegistry", () => {
    test("returns adapters in id order regardless of registration order", () => {
        const forward = new AdapterRegistry().registerDetector(detector("b")).registerDetector(detector("a")).registerDetector(detector("c"));
        const reverse = new AdapterRegistry().registerDetector(detector("c")).registerDetector(detector("a")).registerDetector(detector("b"));

        assert.deepEqual(forward.detectors.map(d => d.id), ["a", "b", "c"]);
        assert.deepEqual(reverse.detectors.map(d => d.id), ["a", "b", "c"]);
    });

    test("rejects duplicate ids, even across adapter kinds", () => {
        const registry = new AdapterRegistry().registerDetector(detector("same"));

        assert.throws(() => registry.registerDetector(detector("same")), /already registered/);
        assert.throws(
            () => registry.registerImportAnalyzer({
                id: "same",
                displayName: "x",
                capabilities: [],
                analyze: async () => ({ edges: [], warnings: [] }),
            }),
            /already registered/,
        );
    });

    test("rejects malformed ids", () => {
        assert.throws(() => new AdapterRegistry().registerDetector(detector("Bad Id")), /Invalid adapter id/);
    });

    test("describes capabilities in a stable order and lists recognized technologies", () => {
        const registry = new AdapterRegistry().registerDetector(detector("zeta")).registerDetector(detector("alpha"));

        assert.deepEqual(registry.describeCapabilities().map(c => c.technology), ["alpha-tech", "zeta-tech"]);
        assert.deepEqual([...registry.recognizedTechnologies()].sort(), ["alpha-tech", "zeta-tech"]);
    });

    test("default registry declares honest support levels", () => {
        const capabilities = createDefaultRegistry().describeCapabilities();
        const level = (technology: string, capability: string): string | undefined =>
            capabilities.find(c => c.technology === technology && c.capability === capability)?.level;

        assert.equal(level("spring-boot", "api-discovery"), "supported");
        assert.equal(level("go", "detection"), "detection-only");
        assert.equal(level("go", "api-discovery"), undefined);
        assert.equal(level("rust", "declared-dependencies"), undefined);
        assert.equal(level("python", "declared-dependencies"), "experimental");
    });

    test("ids are unique across the shipped adapters", () => {
        // Registration throws on duplicates, so building the registry is the check.
        assert.doesNotThrow(() => createDefaultRegistry());
    });
});
