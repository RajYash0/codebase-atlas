/** Static markup of the architecture graph webview (no "vscode" imports). */
export function getGraphBody(): string {
    return /* html */ `
<div id="app">
    <header class="topbar">
        <div class="title">
            <h1>Architecture Graph</h1>
            <div class="subtitle" id="subtitle">Analysing workspace…</div>
        </div>
        <div class="spacer"></div>
        <label class="search">
            <span class="icon" aria-hidden="true">⌕</span>
            <input id="search" type="search" placeholder="Search files   ( / )" aria-label="Search files" autocomplete="off" spellcheck="false">
            <span class="count" id="search-count"></span>
        </label>
        <div class="controls">
            <div class="seg" id="group-by" role="group" aria-label="Group by">
                <button type="button" data-value="project" title="Group files by detected project">Projects</button>
                <button type="button" data-value="folder" title="Group files by folder">Folders</button>
            </div>
            <div class="seg" id="layout" role="group" aria-label="Layout">
                <button type="button" data-value="layered" title="Layered layout (L)">Layered</button>
                <button type="button" data-value="force" title="Force-directed layout (L)">Force</button>
            </div>
            <button class="btn" id="direction" type="button" title="Flow direction"></button>
            <button class="btn warn" id="btn-cycles" type="button" aria-pressed="false" title="Show only circular dependencies (C)">Cycles only</button>
            <button class="btn" id="btn-labels" type="button" aria-pressed="false" title="Show folder paths in labels">Paths</button>
            <button class="btn" id="btn-svg" type="button" title="Export as SVG">SVG</button>
            <button class="btn" id="btn-png" type="button" title="Export as PNG">PNG</button>
            <button class="btn primary" id="btn-refresh" type="button" title="Re-analyse the workspace">↻ Refresh</button>
        </div>
    </header>

    <section class="insights" id="insights" aria-label="Summary"></section>
    <section class="legend" id="legend" aria-label="Groups"></section>

    <main class="stage">
        <div id="graph"></div>
        <div class="empty" id="empty"><div><h2>Nothing to show</h2><p></p></div></div>
        <canvas id="minimap" aria-hidden="true"></canvas>
        <div class="zoombar">
            <button id="zoom-out" type="button" title="Zoom out (-)">−</button>
            <span class="level" id="zoom-level">100%</span>
            <button id="zoom-in" type="button" title="Zoom in (+)">+</button>
            <button id="zoom-fit" type="button" title="Fit to screen (F)">Fit</button>
        </div>
        <div class="hint" id="hint" role="status"></div>
        <aside id="details" aria-label="Details"></aside>
    </main>
</div>`;
}
