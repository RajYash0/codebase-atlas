/** Static markup of the runtime dashboard webview (no "vscode" imports). */
export function getDashboardBody(): string {
    return /* html */ `
<div id="app">
    <header class="topbar">
        <div class="title">
            <h1>Runtime Dashboard</h1>
            <div class="subtitle" id="workspace">Detecting runtimes…</div>
        </div>
        <div class="spacer"></div>
        <div class="toolbar">
            <button class="btn primary" id="start-all" type="button" title="Start every runtime, servers first (Ctrl+Enter)">▶ Start all</button>
            <button class="btn danger" id="stop-all" type="button" title="Stop every running runtime">■ Stop all</button>
            <button class="btn" id="refresh" type="button" title="Detect runtimes again">↻ Refresh</button>
        </div>
    </header>

    <section class="summary" id="summary" aria-label="Runtime summary"></section>

    <section class="panel">
        <div class="panel-head">
            <h2>Runtimes <span class="count" id="runtime-count"></span></h2>
            <div class="spacer"></div>
            <label class="search small"><input id="project-filter" type="search" placeholder="Filter runtimes" aria-label="Filter runtimes" autocomplete="off" spellcheck="false"></label>
        </div>
        <div class="cards" id="cards" aria-live="polite"></div>
        <div class="empty" id="empty" hidden>
            <h3>No runnable projects found</h3>
            <p>Atlas looks for npm, yarn, pnpm and bun scripts, Spring Boot, Quarkus, Django, FastAPI, Flask, Go, Rust, ASP.NET Core, Docker Compose, Rails and Laravel projects.</p>
            <p>You can also declare your own in settings: <code>codebase-atlas.runtime.customRuntimes</code>.</p>
        </div>
    </section>

    <section class="panel logs-panel" id="logs-panel">
        <div class="panel-head">
            <h2>Logs <span class="count" id="log-count"></span></h2>
            <div class="spacer"></div>
            <div class="chips" id="stream-filters" role="group" aria-label="Streams">
                <button class="chip" type="button" data-stream="stdout" aria-pressed="true">stdout</button>
                <button class="chip err" type="button" data-stream="stderr" aria-pressed="true">stderr</button>
                <button class="chip sys" type="button" data-stream="system" aria-pressed="true">system</button>
            </div>
            <label class="search small"><input id="log-search" type="search" placeholder="Search logs   ( / )" aria-label="Search logs" autocomplete="off" spellcheck="false"><span class="matches" id="log-matches"></span></label>
        </div>
        <div class="log-tools">
            <div class="chips" id="project-filters" role="group" aria-label="Show logs from"></div>
            <div class="spacer"></div>
            <label class="check"><input type="checkbox" id="opt-time" checked> Time</label>
            <label class="check"><input type="checkbox" id="opt-wrap" checked> Wrap</label>
            <label class="check"><input type="checkbox" id="opt-follow" checked> Auto-scroll</label>
            <button class="btn small" id="copy-logs" type="button" title="Copy visible lines">Copy</button>
            <button class="btn small" id="save-logs" type="button" title="Save visible lines to a file">Save…</button>
            <button class="btn small" id="open-output" type="button" title="Open the VS Code output channel">Output channel</button>
            <button class="btn small" id="clear-logs" type="button">Clear</button>
        </div>
        <div class="log-wrap">
            <div class="log" id="log" role="log" aria-live="off" tabindex="0"></div>
            <button class="jump" id="jump" type="button" hidden>↓ Jump to latest</button>
        </div>
    </section>

    <div class="toast" id="toast" role="status"></div>
</div>`;
}
