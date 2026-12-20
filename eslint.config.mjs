import typescriptEslint from "typescript-eslint";

export default [{
    ignores: ["src/test/fixtures/**"],
}, {
    files: ["**/*.ts"],
}, {
    plugins: {
        "@typescript-eslint": typescriptEslint.plugin,
    },

    languageOptions: {
        parser: typescriptEslint.parser,
        ecmaVersion: 2022,
        sourceType: "module",
    },

    rules: {
        "@typescript-eslint/naming-convention": ["warn", {
            selector: "import",
            format: ["camelCase", "PascalCase"],
        }],

        curly: "warn",
        eqeqeq: "warn",
        "no-throw-literal": "warn",
        semi: "warn",
    },
},
{
    // The universal core, CLI and pure API parsers must stay independent of
    // VS Code so they can run in the CLI and in plain Node tests.
    files: [
        "src/core/**/*.ts",
        "src/cli/**/*.ts",
        "src/api-explorer/types.ts",
        "src/api-explorer/discovery/openApiAdapter.ts",
        "src/api-explorer/discovery/openApiDetection.ts",
        "src/api-explorer/discovery/springBootParser.ts",
        "src/api-explorer/discovery/springBootAdapter.ts",
        "src/api-explorer/discovery/endpointMerger.ts",
        "src/api-explorer/requests/**/*.ts",
    ],
    rules: {
        "no-restricted-imports": ["error", {
            paths: [{
                name: "vscode",
                message: "The universal core must not depend on VS Code. Put VS Code code in src/integration.",
            }],
        }],
    },
}];
