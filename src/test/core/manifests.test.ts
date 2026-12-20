import * as assert from "node:assert/strict";

import {
    parseGoMod,
    parsePackageJson,
    parsePackageLockVersions,
    parsePom,
    parsePyproject,
    parseRequirementsTxt,
} from "../../core/parsers/manifests";

suite("Manifest parsers", () => {
    test("package.json: invalid or non-object documents are rejected", () => {
        assert.equal(parsePackageJson("{ broken"), undefined);
        assert.equal(parsePackageJson("[]"), undefined);
        assert.deepEqual(parsePackageJson('{"dependencies":{"a":"1","b":2}}')?.dependencies, { a: "1" });
    });

    test("package-lock: reads v3 top-level packages and v1 dependencies, ignores nested copies and junk", () => {
        const v3 = parsePackageLockVersions('{"packages":{"node_modules/a":{"version":"1.0.0"},"node_modules/a/node_modules/b":{"version":"9"}}}');
        const v1 = parsePackageLockVersions('{"dependencies":{"c":{"version":"2.0.0"}}}');

        assert.deepEqual([...v3], [["a", "1.0.0"]]);
        assert.deepEqual([...v1], [["c", "2.0.0"]]);
        assert.equal(parsePackageLockVersions("not json").size, 0);
    });

    test("pom: ignores dependencyManagement, plugin dependencies, profiles and comments", () => {
        const pom = parsePom(`<project><artifactId>p</artifactId>
            <dependencyManagement><dependencies><dependency><groupId>g</groupId><artifactId>managed</artifactId></dependency></dependencies></dependencyManagement>
            <dependencies><dependency><groupId>g</groupId><artifactId>real</artifactId><optional>true</optional></dependency></dependencies>
            <build><plugins><plugin><artifactId>maven-x</artifactId><dependencies><dependency><groupId>g</groupId><artifactId>in-plugin</artifactId></dependency></dependencies></plugin></plugins></build>
            <profiles><profile><dependencies><dependency><groupId>g</groupId><artifactId>in-profile</artifactId></dependency></dependencies></profile></profiles>
            <modules><module>child</module></modules></project>`);

        assert.deepEqual(pom?.dependencies.map(d => d.artifactId), ["real"]);
        assert.equal(pom?.dependencies[0].optional, true);
        assert.deepEqual(pom?.modules, ["child"]);
        assert.equal(parsePom("<nope/>"), undefined);
    });

    test("requirements.txt: extras, markers, comments and non-package lines", () => {
        const { requirements, skipped } = parseRequirementsTxt(
            "Django[argon2]>=4.2 ; python_version>'3.9'\n# comment\n-r base.txt\n./local\nrequests == 2.31.0  # pinned\nPyYAML\n",
        );

        assert.deepEqual(requirements.map(r => [r.normalizedName, r.requirement]), [
            ["django", ">=4.2"],
            ["requests", "== 2.31.0"],
            ["pyyaml", undefined],
        ]);
        assert.equal(skipped, 2);
    });

    test("pyproject: PEP 621 arrays, optional groups and Poetry tables", () => {
        const found = parsePyproject(`[project]
name = "x"
dependencies = [
  "fastapi>=0.100",
  "pydantic",
]

[project.optional-dependencies]
docs = ["mkdocs"]

[tool.poetry.dependencies]
python = "^3.11"
flask = "^3.0"

[tool.poetry.group.dev.dependencies]
pytest = "^8"
`);

        assert.deepEqual(found.map(r => `${r.normalizedName}:${r.group}`).sort(), [
            "fastapi:runtime", "flask:runtime", "mkdocs:optional", "pydantic:runtime", "pytest:dev",
        ]);
    });

    test("go.mod: blocks, single-line requires, indirect markers and module name", () => {
        const mod = parseGoMod("module m/x\nrequire a/b v1.0.0\nrequire (\n  c/d v2.0.0 // indirect\n  e/f v3.0.0\n)\n");

        assert.equal(mod.module, "m/x");
        assert.deepEqual(mod.requirements.map(r => [r.module, r.indirect]).sort(), [["a/b", false], ["c/d", true], ["e/f", false]]);
    });
});
