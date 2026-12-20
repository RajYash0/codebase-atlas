import { createOpenApiProvider } from "./api/openApiProvider";
import { createSpringBootProvider } from "./api/springBootProvider";
import { goDependencyAnalyzer } from "./dependencies/goDependencies";
import { mavenDependencyAnalyzer } from "./dependencies/mavenDependencies";
import { npmDependencyAnalyzer } from "./dependencies/npmDependencies";
import { pythonDependencyAnalyzer } from "./dependencies/pythonDependencies";
import { javaDetector } from "./detectors/javaDetector";
import { manifestOnlyDetector } from "./detectors/manifestOnlyDetector";
import { nodeDetector } from "./detectors/nodeDetector";
import { pythonDetector } from "./detectors/pythonDetector";
import { javaImportAnalyzer } from "./imports/javaImports";
import { jsImportAnalyzer } from "./imports/jsImports";
import { AdapterRegistry } from "./registry";

/** The adapters that ship with Codebase Atlas. */
export function createDefaultRegistry(): AdapterRegistry {
    return new AdapterRegistry()
        .registerDetector(nodeDetector)
        .registerDetector(javaDetector)
        .registerDetector(pythonDetector)
        .registerDetector(manifestOnlyDetector)
        .registerDependencyAnalyzer(npmDependencyAnalyzer)
        .registerDependencyAnalyzer(mavenDependencyAnalyzer)
        .registerDependencyAnalyzer(pythonDependencyAnalyzer)
        .registerDependencyAnalyzer(goDependencyAnalyzer)
        .registerImportAnalyzer(jsImportAnalyzer)
        .registerImportAnalyzer(javaImportAnalyzer)
        .registerApiProvider(createOpenApiProvider())
        .registerApiProvider(createSpringBootProvider());
}
