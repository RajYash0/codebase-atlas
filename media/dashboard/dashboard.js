/* Codebase Atlas - Runtime Dashboard webview.
 *
 * The extension host owns every process; this script only renders what it is
 * told and sends user intent back (start, stop, restart, ...).
 */
(function () {
    'use strict';

    const vscode = acquireVsCodeApi();
    const $ = id => document.getElementById(id);

    const MAX_LOGS = 5000;
    const MAX_DOM_LINES = 2500;
    const ACTIVE = new Set(['starting', 'checking', 'running']);
    const SYSTEM_ID = 'codebase-atlas';

    const STATUS_LABEL = {
        detected: 'Detected', starting: 'Starting', checking: 'Checking health',
        running: 'Running', stopping: 'Stopping', stopped: 'Stopped', failed: 'Failed'
    };

    const MANAGER_BADGE = {
        npm: ['npm', 5], yarn: ['yarn', 200], pnpm: ['pnpm', 35], bun: ['bun', 30], deno: ['deno', 150],
        maven: ['mvn', 12], gradle: ['gradle', 170], python: ['py', 210], go: ['go', 190],
        cargo: ['rs', 20], dotnet: ['.NET', 265], docker: ['docker', 205], ruby: ['rb', 350],
        php: ['php', 240], custom: ['⚙', 280], unknown: ['?', 0]
    };

    // ------------------------------------------------------------------
    // State
    // ------------------------------------------------------------------

    const saved = vscode.getState() || {};

    const state = {
        workspace: '',
        processes: [],
        logs: [],
        statusFilter: null,
        projectText: '',
        logProject: saved.logProject || 'all',
        streams: new Set(saved.streams || ['stdout', 'stderr', 'system']),
        search: '',
        time: saved.time !== false,
        wrap: saved.wrap !== false,
        follow: true,
        stopAllBusy: false,
        pending: new Map(),
        palette: new Map()
    };

    function persist() {
        vscode.setState({
            logProject: state.logProject,
            streams: [...state.streams],
            time: state.time,
            wrap: state.wrap
        });
    }

    const send = (type, extra) => vscode.postMessage(Object.assign({ type }, extra || {}));

    // ------------------------------------------------------------------
    // Helpers
    // ------------------------------------------------------------------

    function el(tag, props, children) {
        const node = document.createElement(tag);
        if (props) {
            for (const key of Object.keys(props)) {
                const value = props[key];
                if (value === undefined || value === null || value === false) { continue; }
                if (key === 'class') { node.className = value; }
                else if (key === 'text') { node.textContent = value; }
                else if (key === 'onclick') { node.addEventListener('click', value); }
                else if (key === 'style') { node.setAttribute('style', value); }
                else { node.setAttribute(key, value === true ? '' : String(value)); }
            }
        }
        for (const child of children || []) { if (child) { node.appendChild(child); } }
        return node;
    }

    function toast(text, isError) {
        const node = $('toast');
        node.textContent = text;
        node.classList.toggle('error', Boolean(isError));
        node.classList.add('show');
        clearTimeout(toast.timer);
        toast.timer = setTimeout(() => node.classList.remove('show'), isError ? 5200 : 2400);
    }

    function formatDuration(ms) {
        const total = Math.max(0, Math.floor(ms / 1000));
        const h = Math.floor(total / 3600);
        const m = Math.floor((total % 3600) / 60);
        const s = total % 60;
        if (h > 0) { return h + 'h ' + String(m).padStart(2, '0') + 'm'; }
        if (m > 0) { return m + 'm ' + String(s).padStart(2, '0') + 's'; }
        return s + 's';
    }

    function middleTruncate(text, max) {
        if (text.length <= max) { return text; }
        const keep = Math.floor((max - 1) / 2);
        return text.slice(0, keep) + '…' + text.slice(text.length - keep);
    }

    function projectHue(id) {
        let hash = 0;
        for (let i = 0; i < id.length; i++) { hash = (hash * 31 + id.charCodeAt(i)) | 0; }
        return Math.abs(hash) % 360;
    }

    const colorFor = id => 'hsl(' + projectHue(id) + ' 70% 62%)';

    // ------------------------------------------------------------------
    // Summary
    // ------------------------------------------------------------------

    const TILES = [
        { key: 'detected', label: 'Detected', tone: 'var(--c-detected)', match: () => true },
        { key: 'running', label: 'Running', tone: 'var(--c-running)', match: p => p.status === 'running' },
        { key: 'checking', label: 'Checking health', tone: 'var(--c-checking)', match: p => p.status === 'checking' },
        { key: 'busy', label: 'Starting / stopping', tone: 'var(--c-busy)', match: p => p.status === 'starting' || p.status === 'stopping' },
        { key: 'stopped', label: 'Stopped', tone: 'var(--c-stopped)', match: p => p.status === 'stopped' },
        { key: 'failed', label: 'Failed', tone: 'var(--c-failed)', match: p => p.status === 'failed' }
    ];

    function renderSummary() {
        const box = $('summary');
        box.replaceChildren();

        for (const tile of TILES) {
            const count = state.processes.filter(tile.match).length;
            const pressed = state.statusFilter === tile.key;
            const button = el('button', {
                class: 'tile' + (count === 0 ? ' zero' : ''), type: 'button',
                style: '--tone:' + tile.tone,
                'aria-pressed': String(pressed),
                title: tile.key === 'detected' ? 'Show all runtimes' : 'Show only: ' + tile.label.toLowerCase()
            }, [
                el('span', { class: 'num', text: String(count) }),
                el('span', { class: 'lbl', text: tile.label })
            ]);
            button.addEventListener('click', () => {
                state.statusFilter = tile.key === 'detected' || pressed ? null : tile.key;
                renderSummary();
                renderCards();
            });
            box.appendChild(button);
        }

        const anyActive = state.processes.some(p => ACTIVE.has(p.status) || p.status === 'stopping' || p.status === 'failed');
        $('start-all').disabled = state.processes.length === 0 || state.stopAllBusy;
        $('stop-all').disabled = !anyActive || state.stopAllBusy;
        $('stop-all').textContent = state.stopAllBusy ? 'Stopping…' : '■ Stop all';
    }

    // ------------------------------------------------------------------
    // Cards
    // ------------------------------------------------------------------

    function visibleProcesses() {
        const tile = TILES.find(t => t.key === state.statusFilter);
        const text = state.projectText.trim().toLowerCase();

        return state.processes.filter(item => {
            if (tile && !tile.match(item)) { return false; }
            if (!text) { return true; }
            const p = item.project;
            return [p.name, p.directory, p.framework || '', p.manager, p.type].join(' ').toLowerCase().includes(text);
        });
    }

    function actionButton(label, onClick, options) {
        const opts = options || {};
        const button = el('button', {
            class: 'btn' + (opts.kind ? ' ' + opts.kind : ''), type: 'button', text: label,
            title: opts.title, disabled: Boolean(opts.disabled)
        });
        button.addEventListener('click', onClick);
        return button;
    }

    function markPending(id) {
        state.pending.set(id, Date.now());
        renderCards();
        setTimeout(() => {
            if (state.pending.has(id) && Date.now() - state.pending.get(id) >= 9000) {
                state.pending.delete(id);
                renderCards();
            }
        }, 9200);
    }

    function renderCard(item) {
        const p = item.project;
        const status = item.status;
        const busy = state.pending.has(p.id);
        const active = ACTIVE.has(status);
        const manager = MANAGER_BADGE[p.manager] || MANAGER_BADGE.unknown;

        const card = el('article', { class: 'card', 'data-status': status, 'data-id': p.id });

        const tags = el('div', { class: 'tags' });
        const addTag = text => { if (text) { tags.appendChild(el('span', { class: 'tag', text })); } };
        addTag(p.framework);
        addTag(p.manager);
        addTag(p.type !== 'unknown' ? p.type : '');
        if (p.source === 'configured') { addTag('custom'); }

        card.appendChild(el('div', { class: 'card-head' }, [
            el('div', { class: 'badge-icon', style: '--hue:' + manager[1], text: manager[0], title: p.manager, 'data-long': manager[0].length > 3 }),
            el('div', { class: 'card-title' }, [el('h3', { text: p.name, title: p.name }), tags]),
            el('span', { class: 'pill' }, [el('span', { class: 'dot' }), el('span', { text: STATUS_LABEL[status] || status })])
        ]));

        const facts = el('dl', { class: 'facts' });
        const fact = (name, value, title) => {
            facts.appendChild(el('dt', { text: name }));
            const dd = el('dd', { title });
            if (value instanceof Node) { dd.appendChild(value); } else { dd.textContent = value; }
            facts.appendChild(dd);
        };

        fact('Directory', middleTruncate(p.directory, 58), p.directory);

        if (item.url) {
            const link = el('a', { text: item.url, role: 'link', tabindex: 0, title: 'Open ' + item.url });
            link.addEventListener('click', () => send('openUrl', { projectId: p.id }));
            link.addEventListener('keydown', event => { if (event.key === 'Enter') { send('openUrl', { projectId: p.id }); } });
            fact('URL', link);
        } else {
            fact('URL', active ? 'Waiting for the app to report one…' : 'Not detected yet');
        }

        if (item.pid) { fact('PID', String(item.pid)); }
        if (item.startedAt && active) {
            const uptime = el('span', { 'data-since': item.startedAt, text: formatDuration(Date.now() - Date.parse(item.startedAt)) });
            fact('Uptime', uptime);
        }
        if (item.restarts > 0) { fact('Restarts', String(item.restarts)); }
        if (status === 'failed' || status === 'stopped') {
            if (item.exitCode !== undefined && item.exitCode !== null) { fact('Exit code', String(item.exitCode)); }
        }
        card.appendChild(facts);

        const command = el('div', { class: 'command' }, [el('code', { text: item.commandLine, title: item.commandLine })]);
        const copy = el('button', { class: 'btn', type: 'button', text: 'Copy', title: 'Copy "cd" + command to run it in a terminal' });
        copy.addEventListener('click', () => send('copyCommand', { projectId: p.id }));
        command.appendChild(copy);
        card.appendChild(command);

        if (item.error) { card.appendChild(el('div', { class: 'error', text: item.error })); }

        const actions = el('div', { class: 'actions' });
        const stopping = status === 'stopping';
        const lock = busy || state.stopAllBusy;

        if (status === 'failed') {
            actions.appendChild(actionButton('↻ Restart', () => { send('restart', { projectId: p.id }); markPending(p.id); },
                { kind: 'primary', disabled: lock, title: 'Stop the failed process and start it again' }));
        } else {
            actions.appendChild(actionButton('▶ Start', () => { send('start', { projectId: p.id }); markPending(p.id); },
                { kind: 'primary', disabled: lock || active || stopping }));
        }
        actions.appendChild(actionButton('■ Stop', () => { send('stop', { projectId: p.id }); markPending(p.id); },
            { kind: 'danger', disabled: lock || stopping || !(active || status === 'failed') }));
        if (status !== 'failed') {
            actions.appendChild(actionButton('↻ Restart', () => { send('restart', { projectId: p.id }); markPending(p.id); },
                { disabled: lock || stopping || !active }));
        }
        if (item.url) {
            actions.appendChild(actionButton('Open', () => send('openUrl', { projectId: p.id }), { title: 'Open ' + item.url }));
        }
        actions.appendChild(actionButton('Logs', () => {
            state.logProject = p.id;
            persist();
            renderProjectFilters();
            renderLogs();
            $('logs-panel').scrollIntoView({ behavior: 'smooth', block: 'start' });
        }, { title: 'Show only this runtime in the log viewer' }));
        actions.appendChild(actionButton('Folder', () => send('revealFolder', { projectId: p.id }), { title: 'Reveal in file explorer' }));
        card.appendChild(actions);

        return card;
    }

    function renderCards() {
        const container = $('cards');
        const items = visibleProcesses();
        container.replaceChildren(...items.map(renderCard));

        const filtered = items.length !== state.processes.length;
        $('runtime-count').textContent = state.processes.length === 0 ? '' :
            filtered ? items.length + ' of ' + state.processes.length : String(state.processes.length);

        $('empty').hidden = state.processes.length !== 0;
        if (state.processes.length > 0 && items.length === 0) {
            container.appendChild(el('div', { class: 'empty', text: 'No runtime matches the current filter.' }));
        }
    }

    function tickUptime() {
        for (const node of document.querySelectorAll('[data-since]')) {
            node.textContent = formatDuration(Date.now() - Date.parse(node.getAttribute('data-since')));
        }
    }

    // ------------------------------------------------------------------
    // Logs
    // ------------------------------------------------------------------

    const ANSI_PATTERN = /\x1b\[([0-9;?]*)([ -\/]*)([@-~])/g;

    /** Turns a string with SGR escape codes into styled spans (other codes are dropped). */
    function ansiToNodes(text, highlight) {
        const nodes = [];
        let fg = null;
        let bold = false;
        let last = 0;

        const push = chunk => {
            if (!chunk) { return; }
            const classes = [];
            if (fg !== null) { classes.push('fg-' + fg); }
            if (bold) { classes.push('ansi-1'); }

            const parts = highlight ? splitMatches(chunk, highlight) : [[chunk, false]];
            const fragment = document.createDocumentFragment();
            for (const [part, hit] of parts) {
                fragment.appendChild(hit ? el('mark', { text: part }) : document.createTextNode(part));
            }

            if (classes.length === 0) { nodes.push(fragment); }
            else { const span = el('span', { class: classes.join(' ') }); span.appendChild(fragment); nodes.push(span); }
        };

        text.replace(ANSI_PATTERN, (match, params, _inter, final, offset) => {
            push(text.slice(last, offset));
            last = offset + match.length;

            if (final !== 'm') { return match; }
            const codes = params === '' ? [0] : params.split(';').map(Number);
            for (const code of codes) {
                if (code === 0) { fg = null; bold = false; }
                else if (code === 1) { bold = true; }
                else if (code === 22) { bold = false; }
                else if (code >= 30 && code <= 37) { fg = code - 30; }
                else if (code >= 90 && code <= 97) { fg = code - 90 + 8; }
                else if (code === 39) { fg = null; }
            }
            return match;
        });

        push(text.slice(last));
        return nodes;
    }

    function splitMatches(text, needle) {
        const lower = text.toLowerCase();
        const target = needle.toLowerCase();
        const parts = [];
        let from = 0;
        for (;;) {
            const at = lower.indexOf(target, from);
            if (at < 0) { break; }
            if (at > from) { parts.push([text.slice(from, at), false]); }
            parts.push([text.slice(at, at + target.length), true]);
            from = at + target.length;
        }
        if (from < text.length) { parts.push([text.slice(from), false]); }
        return parts.length ? parts : [[text, false]];
    }

    const stripAnsi = text => text.replace(ANSI_PATTERN, '');

    function levelOf(entry) {
        if (entry.stream === 'system') { return ''; }
        const plain = entry.plain;
        if (/\b(ERROR|FATAL|SEVERE|CRITICAL)\b|\bException\b|\bTraceback\b|\bfailed\b/i.test(plain)) { return 'error'; }
        if (/\bWARN(ING)?\b/i.test(plain)) { return 'warn'; }
        return '';
    }

    /** One incoming chunk becomes one entry per line. */
    function ingest(log) {
        const lines = String(log.message).split(/\r?\n/);
        if (lines.length > 1 && lines[lines.length - 1] === '') { lines.pop(); }
        const time = new Date(log.timestamp);
        const stamp = isNaN(time) ? '' : time.toLocaleTimeString([], { hour12: false });
        const out = [];

        for (const raw of lines) {
            const text = raw.replace(/\r/g, '');
            const entry = { projectId: log.projectId, projectName: log.projectName, stream: log.stream, text, plain: stripAnsi(text), stamp };
            if (entry.plain.trim() === '' && lines.length > 1) { continue; }
            entry.level = levelOf(entry);
            out.push(entry);
        }
        return out;
    }

    function passes(entry) {
        if (!state.streams.has(entry.stream)) { return false; }
        if (state.logProject !== 'all' && entry.projectId !== state.logProject) { return false; }
        if (state.search && !entry.plain.toLowerCase().includes(state.search.toLowerCase())) { return false; }
        return true;
    }

    function lineNode(entry) {
        const color = entry.projectId === SYSTEM_ID ? 'var(--c-detected)' : colorFor(entry.projectId);
        const row = el('div', { class: 'line ' + entry.stream + (entry.level ? ' ' + entry.level : '') }, [
            el('span', { class: 'ts', text: entry.stamp }),
            el('span', { class: 'src', style: 'color:' + color, text: entry.projectName, title: entry.projectName })
        ]);
        const message = el('span', { class: 'msg' });
        for (const node of ansiToNodes(entry.text, state.search)) { message.appendChild(node); }
        row.appendChild(message);
        return row;
    }

    function atBottom(node) { return node.scrollHeight - node.scrollTop - node.clientHeight < 28; }

    function scrollToEnd() {
        const log = $('log');
        log.scrollTop = log.scrollHeight;
    }

    function updateLogMeta(shown) {
        $('log-count').textContent = shown + ' / ' + state.logs.length + ' lines';
        $('log-matches').textContent = state.search ? shown + ' match' + (shown === 1 ? '' : 'es') : '';
    }

    function renderLogs() {
        const log = $('log');
        const matching = [];
        for (let i = state.logs.length - 1; i >= 0 && matching.length < MAX_DOM_LINES; i--) {
            if (passes(state.logs[i])) { matching.push(state.logs[i]); }
        }
        matching.reverse();

        log.classList.toggle('nowrap', !state.wrap);
        log.classList.toggle('notime', !state.time);
        log.replaceChildren(...matching.map(lineNode));

        if (matching.length === 0) {
            log.appendChild(el('div', { class: 'none', text: state.logs.length === 0
                ? 'No runtime logs yet. Start a runtime to see its output here.'
                : 'No log lines match the current filters.' }));
        }

        updateLogMeta(matching.length);
        if (state.follow) { scrollToEnd(); }
    }

    function appendLogs(entries) {
        const log = $('log');
        const fresh = entries.filter(passes);
        const none = log.querySelector('.none');

        if (fresh.length > 0) {
            if (none) { none.remove(); }
            const fragment = document.createDocumentFragment();
            for (const entry of fresh) { fragment.appendChild(lineNode(entry)); }
            log.appendChild(fragment);
            while (log.childElementCount > MAX_DOM_LINES) { log.firstElementChild.remove(); }
            if (state.follow) { scrollToEnd(); }
        }

        updateLogMeta(log.querySelector('.none') ? 0 : log.childElementCount);
    }

    function addLogs(rawLogs) {
        const entries = [];
        for (const raw of rawLogs) { entries.push(...ingest(raw)); }
        state.logs.push(...entries);
        if (state.logs.length > MAX_LOGS) { state.logs.splice(0, state.logs.length - MAX_LOGS); }
        ensureProjectChips();
        appendLogs(entries);
    }

    function renderProjectFilters() {
        const box = $('project-filters');
        box.replaceChildren();

        const add = (id, label, color) => {
            const chip = el('button', { class: 'chip', type: 'button', 'aria-pressed': String(state.logProject === id), title: 'Show logs from ' + label }, [
                color ? el('span', { class: 'dot', style: 'background:' + color }) : null,
                el('span', { text: label })
            ]);
            chip.addEventListener('click', () => { state.logProject = id; persist(); renderProjectFilters(); renderLogs(); });
            box.appendChild(chip);
        };

        add('all', 'All');
        for (const item of state.processes) { add(item.project.id, item.project.name, colorFor(item.project.id)); }
        if (state.logs.some(entry => entry.projectId === SYSTEM_ID)) { add(SYSTEM_ID, 'Atlas', 'var(--c-detected)'); }

        if (state.logProject !== 'all' && state.logProject !== SYSTEM_ID &&
            !state.processes.some(item => item.project.id === state.logProject)) {
            state.logProject = 'all';
        }
    }

    function ensureProjectChips() {
        const hasSystem = state.logs.some(entry => entry.projectId === SYSTEM_ID);
        const chipCount = $('project-filters').childElementCount;
        if (chipCount !== state.processes.length + 1 + (hasSystem ? 1 : 0)) { renderProjectFilters(); }
    }

    function visibleLogText() {
        return [...$('log').querySelectorAll('.line')].map(row => {
            const parts = [];
            if (state.time) { parts.push(row.querySelector('.ts').textContent); }
            parts.push('[' + row.querySelector('.src').textContent + ']');
            parts.push(row.querySelector('.msg').textContent);
            return parts.join(' ');
        }).join('\n');
    }

    async function copyText(text) {
        try {
            await navigator.clipboard.writeText(text);
        } catch (error) {
            const area = document.createElement('textarea');
            area.value = text;
            document.body.appendChild(area);
            area.select();
            document.execCommand('copy');
            area.remove();
        }
        toast('Copied ' + text.split('\n').length + ' lines.');
    }

    // ------------------------------------------------------------------
    // Wiring
    // ------------------------------------------------------------------

    function setProcesses(processes) {
        state.processes = processes;
        // A status change means the host acted on the request.
        for (const item of processes) {
            if (state.pending.has(item.project.id) && (Date.now() - state.pending.get(item.project.id) > 400)) {
                state.pending.delete(item.project.id);
            }
        }
        renderSummary();
        renderCards();
        ensureProjectChips();
    }

    function bind() {
        $('start-all').addEventListener('click', () => send('startAll'));
        $('stop-all').addEventListener('click', () => { state.stopAllBusy = true; renderSummary(); renderCards(); send('stopAll'); });
        $('refresh').addEventListener('click', () => { send('refresh'); toast('Detecting runtimes…'); });
        $('open-output').addEventListener('click', () => send('showLogs'));
        $('clear-logs').addEventListener('click', () => send('clearLogs'));
        $('copy-logs').addEventListener('click', () => copyText(visibleLogText()));
        $('save-logs').addEventListener('click', () => {
            const text = visibleLogText();
            if (!text) { toast('There are no log lines to save.', true); return; }
            const current = state.processes.find(item => item.project.id === state.logProject);
            send('saveLogs', { text, suggestedName: current ? current.project.name + '-logs' : 'runtime-logs' });
        });

        $('project-filter').addEventListener('input', event => { state.projectText = event.target.value; renderCards(); });

        const search = $('log-search');
        search.addEventListener('input', () => { state.search = search.value.trim(); renderLogs(); });
        search.addEventListener('keydown', event => {
            if (event.key === 'Escape') { search.value = ''; state.search = ''; renderLogs(); search.blur(); }
        });

        for (const chip of document.querySelectorAll('#stream-filters .chip')) {
            chip.setAttribute('aria-pressed', String(state.streams.has(chip.dataset.stream)));
            chip.addEventListener('click', () => {
                const stream = chip.dataset.stream;
                if (state.streams.has(stream)) { state.streams.delete(stream); } else { state.streams.add(stream); }
                chip.setAttribute('aria-pressed', String(state.streams.has(stream)));
                persist();
                renderLogs();
            });
        }

        $('opt-time').checked = state.time;
        $('opt-wrap').checked = state.wrap;
        $('opt-time').addEventListener('change', event => { state.time = event.target.checked; persist(); renderLogs(); });
        $('opt-wrap').addEventListener('change', event => { state.wrap = event.target.checked; persist(); renderLogs(); });
        $('opt-follow').addEventListener('change', event => {
            state.follow = event.target.checked;
            if (state.follow) { scrollToEnd(); $('jump').hidden = true; }
        });

        const log = $('log');
        log.addEventListener('scroll', () => {
            const bottom = atBottom(log);
            if (bottom !== state.follow) {
                state.follow = bottom;
                $('opt-follow').checked = bottom;
            }
            $('jump').hidden = bottom;
        });
        $('jump').addEventListener('click', () => {
            state.follow = true;
            $('opt-follow').checked = true;
            $('jump').hidden = true;
            scrollToEnd();
        });

        window.addEventListener('keydown', event => {
            const tag = document.activeElement && document.activeElement.tagName;
            if (event.key === '/' && tag !== 'INPUT') { event.preventDefault(); search.focus(); search.select(); }
            else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !$('start-all').disabled) { send('startAll'); }
        });

        window.addEventListener('message', event => {
            const message = event.data;
            if (!message || typeof message !== 'object') { return; }

            switch (message.type) {
                case 'initialData':
                    state.workspace = message.workspaceName || '';
                    $('workspace').textContent = state.workspace;
                    state.logs = [];
                    for (const raw of message.logs || []) { state.logs.push(...ingest(raw)); }
                    setProcesses(message.processes || []);
                    renderProjectFilters();
                    renderLogs();
                    break;
                case 'processes': setProcesses(message.processes || []); break;
                case 'status': break;
                case 'log': addLogs([message.log]); break;
                case 'logs': addLogs(message.logs || []); break;
                case 'clearLogs':
                    state.logs = [];
                    renderProjectFilters();
                    renderLogs();
                    break;
                case 'operationStarted':
                    if (message.operation === 'stopAll') { state.stopAllBusy = true; renderSummary(); renderCards(); }
                    break;
                case 'operationFinished':
                    if (message.operation === 'stopAll') { state.stopAllBusy = false; renderSummary(); renderCards(); }
                    break;
                case 'stopAllResult':
                    toast('Stopped ' + message.succeeded + ' runtime' + (message.succeeded === 1 ? '' : 's') +
                        (message.failed ? ', ' + message.failed + ' failed' : '') + '.', message.failed > 0);
                    break;
                case 'operationError':
                    state.pending.clear();
                    renderCards();
                    toast(String(message.message || 'Something went wrong.'), true);
                    break;
                case 'toast': toast(String(message.text || '')); break;
                default: break;
            }
        });

        setInterval(tickUptime, 1000);
    }

    bind();
    renderSummary();
    renderProjectFilters();
    renderLogs();
    send('refresh');

    window.__atlasDashboard = { state };
})();
