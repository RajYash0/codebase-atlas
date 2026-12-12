/**
 * Interfaces for API flow mapping (planned for v0.0.7).
 *
 * v0.0.6 deliberately ships only these contracts. Matching a frontend call
 * to a backend route from source text is a static heuristic: it never
 * proves what happens at runtime, so every match carries a confidence level
 * and unresolved calls stay visible.
 */

import type { HttpMethod, SourceLocation } from "../types";

export type FlowConfidence = "high" | "probable" | "unresolved";

/** An HTTP call found in frontend source code. */
export interface FrontendApiCall {
    method?: HttpMethod;

    /**
     * URL or path as written in source, with dynamic parts replaced by
     * template placeholders when they can be recognized.
     */
    urlExpression: string;

    /** True when the URL could not be reduced to a static template. */
    isDynamic: boolean;

    source: SourceLocation;
}

/** A frontend call paired (or not) with a discovered backend endpoint. */
export interface ApiFlowLink {
    call: FrontendApiCall;

    /** Id of the matched ApiEndpoint; absent when unresolved. */
    endpointId?: string;

    confidence: FlowConfidence;

    /** Why this confidence was assigned, for display to the user. */
    reason: string;
}

/** Finds frontend API calls in source text. Implemented in a later milestone. */
export interface FrontendCallExtractor {
    extract(source: string, filePath: string): FrontendApiCall[];
}
