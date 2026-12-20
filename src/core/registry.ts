import type {
    AdapterMetadata,
    ApiDiscoveryProvider,
    DependencyAnalyzer,
    ImportAnalyzer,
    ProjectDetector,
} from "./contracts";
import type { CapabilityReport } from "./model";

function byId<T extends AdapterMetadata>(a: T, b: T): number {
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * Holds the registered adapters.
 *
 * Ordering is deterministic: adapters are always returned sorted by id,
 * independent of registration order, so results never depend on which
 * module happened to register first.
 */
export class AdapterRegistry {
    private readonly ids = new Set<string>();
    private readonly detectorList: ProjectDetector[] = [];
    private readonly dependencyList: DependencyAnalyzer[] = [];
    private readonly importList: ImportAnalyzer[] = [];
    private readonly apiList: ApiDiscoveryProvider[] = [];

    public registerDetector(adapter: ProjectDetector): this {
        this.claim(adapter);
        this.detectorList.push(adapter);
        return this;
    }

    public registerDependencyAnalyzer(adapter: DependencyAnalyzer): this {
        this.claim(adapter);
        this.dependencyList.push(adapter);
        return this;
    }

    public registerImportAnalyzer(adapter: ImportAnalyzer): this {
        this.claim(adapter);
        this.importList.push(adapter);
        return this;
    }

    public registerApiProvider(adapter: ApiDiscoveryProvider): this {
        this.claim(adapter);
        this.apiList.push(adapter);
        return this;
    }

    public get detectors(): readonly ProjectDetector[] {
        return [...this.detectorList].sort(byId);
    }

    public get dependencyAnalyzers(): readonly DependencyAnalyzer[] {
        return [...this.dependencyList].sort(byId);
    }

    public get importAnalyzers(): readonly ImportAnalyzer[] {
        return [...this.importList].sort(byId);
    }

    public get apiProviders(): readonly ApiDiscoveryProvider[] {
        return [...this.apiList].sort(byId);
    }

    private get all(): AdapterMetadata[] {
        return [
            ...this.detectors,
            ...this.dependencyAnalyzers,
            ...this.importAnalyzers,
            ...this.apiProviders,
        ];
    }

    /** Every declared capability, sorted by technology, capability, adapter. */
    public describeCapabilities(): CapabilityReport[] {
        return this.all
            .flatMap(adapter =>
                adapter.capabilities.map(capability => ({
                    ...capability,
                    adapterId: adapter.id,
                })),
            )
            .sort((a, b) =>
                `${a.technology}|${a.capability}|${a.adapterId}`.localeCompare(
                    `${b.technology}|${b.capability}|${b.adapterId}`,
                ),
            );
    }

    /** Technology ids that at least one adapter claims to recognize. */
    public recognizedTechnologies(): Set<string> {
        return new Set(
            this.describeCapabilities()
                .filter(report => report.capability === "detection")
                .map(report => report.technology),
        );
    }

    private claim(adapter: AdapterMetadata): void {
        if (!/^[a-z][a-z0-9.-]*$/.test(adapter.id)) {
            throw new Error(
                `Invalid adapter id "${adapter.id}". Use lower-case letters, digits, "." and "-".`,
            );
        }

        if (this.ids.has(adapter.id)) {
            throw new Error(`An adapter with id "${adapter.id}" is already registered.`);
        }

        this.ids.add(adapter.id);
    }
}
