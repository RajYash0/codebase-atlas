// Codebase Atlas — API Explorer webview client.
// Security: all workspace-derived text (summaries, descriptions, paths, schemas,
// response bodies) is rendered with textContent / createTextNode only, never innerHTML.
(function () {
    'use strict';

    const vscode = acquireVsCodeApi();
    const persisted = vscode.getState() || {};

    const FRAMEWORK_LABELS = {
        'openapi': 'OpenAPI',
        'spring-boot': 'Spring Boot',
        'express': 'Express',
        'fastapi': 'FastAPI',
        'nextjs': 'Next.js',
        'unknown': 'Other'
    };

    const state = {
        endpoints: [],
        warnings: [],
        sourceFiles: [],
        discoveredAt: undefined,
        scanning: false,
        trusted: true,
        defaults: { baseUrl: 'http://localhost:8080', timeoutSeconds: 30 },
        filter: '',
        methods: new Set(),
        selectedId: undefined,
        loaded: false
    };

    // Per-endpoint form values and results live only in memory (never persisted),
    // so credentials typed into headers are not stored anywhere.
    const forms = new Map();
    const responses = new Map();
    const sending = new Set();

    const $ = (id) => document.getElementById(id);

    function h(tag, props, ...children) {
        const el = document.createElement(tag);
        if (props) {
            for (const [key, value] of Object.entries(props)) {
                if (value === undefined || value === null || value === false) { continue; }
                if (key === 'class') { el.className = value; }
                else if (key === 'text') { el.textContent = value; }
                else if (key.startsWith('on')) { el.addEventListener(key.slice(2), value); }
                else if (key === 'disabled' || key === 'checked' || key === 'open' || key === 'readOnly') { el[key] = Boolean(value); }
                else { el.setAttribute(key, String(value)); }
            }
        }
        for (const child of children.flat(Infinity)) {
            if (child === undefined || child === null || child === false) { continue; }
            el.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
        }
        return el;
    }

    function post(message) { vscode.postMessage(message); }

    // ---------- helpers ----------

    function frameworkLabel(endpoint) { return FRAMEWORK_LABELS[endpoint.framework] || endpoint.framework; }

    function confidenceLabel(level) {
        return level === 'high' ? 'High confidence' : level === 'medium' ? 'Probable' : 'Low confidence';
    }

    function methodBadge(method) { return h('span', { class: 'method m-' + method, text: method }); }

    function confidenceDot(level) {
        return h('span', { class: 'dot c-' + level, title: confidenceLabel(level), 'aria-label': confidenceLabel(level) });
    }

    function pretty(value, limit) {
        let text;
        try { text = JSON.stringify(value, null, 2); } catch (e) { text = String(value); }
        if (text && text.length > limit) { return text.slice(0, limit) + '\n… (truncated)'; }
        return text || '';
    }

    function schemaSkeleton(schema, depth) {
        if (!schema || typeof schema !== 'object' || depth > 4) { return null; }
        if (schema.example !== undefined) { return schema.example; }
        if (schema.default !== undefined) { return schema.default; }
        if (Array.isArray(schema.enum) && schema.enum.length) { return schema.enum[0]; }
        switch (schema.type) {
            case 'string': return schema.format === 'date-time' ? '2024-01-01T00:00:00Z' : 'string';
            case 'integer': case 'number': return 0;
            case 'boolean': return false;
            case 'array': return [schemaSkeleton(schema.items, depth + 1)];
            case 'object': default: {
                const out = {};
                const props = schema.properties && typeof schema.properties === 'object' ? schema.properties : {};
                for (const key of Object.keys(props)) { out[key] = schemaSkeleton(props[key], depth + 1); }
                return out;
            }
        }
    }

    function matchesFilter(endpoint) {
        if (state.methods.size > 0 && !state.methods.has(endpoint.method)) { return false; }
        const needle = state.filter.trim().toLowerCase();
        if (!needle) { return true; }
        const hay = [endpoint.method, endpoint.path, endpoint.summary || '', endpoint.operationId || '',
            (endpoint.tags || []).join(' '), endpoint.source ? endpoint.source.filePath : ''].join(' ').toLowerCase();
        return needle.split(/\s+/).every((part) => hay.includes(part));
    }

    function groupKey(endpoint) {
        const file = endpoint.source ? endpoint.source.filePath : 'unknown source';
        return frameworkLabel(endpoint) + ' · ' + file;
    }

    // ---------- toolbar ----------

    function renderToolbar() {
        $('scan-status').textContent = state.scanning
            ? 'Scanning workspace…'
            : state.discoveredAt
                ? state.endpoints.length + ' endpoint(s) · scanned ' + new Date(state.discoveredAt).toLocaleTimeString()
                : '';
        $('rescan').disabled = state.scanning;
        $('progress').hidden = !state.scanning;

        const chips = $('method-chips');
        chips.textContent = '';
        const present = [...new Set(state.endpoints.map((e) => e.method))];
        const order = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];
        for (const method of order.filter((m) => present.includes(m))) {
            const active = state.methods.has(method);
            chips.appendChild(h('button', {
                class: 'chip' + (active ? ' active' : ''),
                'aria-pressed': String(active),
                text: method,
                onclick: () => {
                    if (state.methods.has(method)) { state.methods.delete(method); } else { state.methods.add(method); }
                    renderToolbar();
                    renderList();
                }
            }));
        }
    }

    function renderWarnings() {
        const box = $('warnings');
        box.textContent = '';
        if (state.warnings.length === 0) { box.hidden = true; return; }
        box.hidden = false;
        box.appendChild(h('details', null,
            h('summary', { text: state.warnings.length + ' discovery warning(s)' }),
            h('ul', null, state.warnings.map((w) => h('li', { text: w })))
        ));
    }

    // ---------- endpoint list ----------

    function renderList() {
        const list = $('list');
        list.textContent = '';

        if (!state.loaded || (state.scanning && state.endpoints.length === 0)) {
            list.appendChild(h('p', { class: 'empty', text: 'Scanning for APIs…' }));
            return;
        }

        if (state.endpoints.length === 0) {
            list.appendChild(h('div', { class: 'empty' },
                h('p', { text: 'No API endpoints were found.' }),
                h('p', { class: 'hint', text: 'Atlas looks for OpenAPI 3 files (JSON/YAML) and Spring Boot controllers (Java). You can also pick a specification file manually.' })));
            return;
        }

        const visible = state.endpoints.filter(matchesFilter);
        if (visible.length === 0) {
            list.appendChild(h('p', { class: 'empty', text: 'No endpoints match the current filter.' }));
            return;
        }

        const groups = new Map();
        for (const endpoint of visible) {
            const key = groupKey(endpoint);
            if (!groups.has(key)) { groups.set(key, []); }
            groups.get(key).push(endpoint);
        }

        for (const [key, items] of [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
            items.sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method));
            const hasSelected = items.some((e) => e.id === state.selectedId);
            list.appendChild(h('details', { class: 'group', open: true },
                h('summary', null, h('span', { class: 'group-name', text: key }), h('span', { class: 'count', text: String(items.length) })),
                items.map((endpoint) => h('button', {
                    class: 'row' + (endpoint.id === state.selectedId ? ' selected' : ''),
                    'data-id': endpoint.id,
                    onclick: () => { state.selectedId = endpoint.id; renderList(); renderDetail(); }
                }, methodBadge(endpoint.method), h('span', { class: 'path', text: endpoint.path }), confidenceDot(endpoint.confidence)))
            ));
            void hasSelected;
        }
    }

    // ---------- detail ----------

    function section(title, ...content) { return h('section', { class: 'section' }, h('h3', { text: title }), content); }

    function table(headers, rows) {
        return h('table', null,
            h('thead', null, h('tr', null, headers.map((t) => h('th', { text: t })))),
            h('tbody', null, rows.map((cells) => h('tr', null, cells.map((c) => h('td', null, c))))));
    }

    function schemaView(schema) {
        if (!schema) { return null; }
        return h('details', { class: 'schema' }, h('summary', { text: 'Schema' }), h('pre', { text: pretty(schema, 4000) }));
    }

    function renderDetail() {
        const pane = $('detail');
        pane.textContent = '';
        const endpoint = state.endpoints.find((e) => e.id === state.selectedId);

        if (!endpoint) {
            pane.appendChild(h('div', { class: 'empty' }, h('p', { text: 'Select an endpoint to inspect it.' })));
            return;
        }

        pane.appendChild(h('header', { class: 'detail-head' },
            methodBadge(endpoint.method), h('h2', { text: endpoint.path })));

        pane.appendChild(h('div', { class: 'badges' },
            h('span', { class: 'badge', text: frameworkLabel(endpoint) }),
            h('span', { class: 'badge', text: endpoint.discoverySource === 'openapi-spec' ? 'From specification' : 'From source code' }),
            h('span', { class: 'badge conf c-' + endpoint.confidence }, confidenceDot(endpoint.confidence), ' ' + confidenceLabel(endpoint.confidence)),
            (endpoint.tags || []).map((t) => h('span', { class: 'badge tag', text: t }))));

        if (endpoint.summary) { pane.appendChild(h('p', { class: 'summary', text: endpoint.summary })); }
        if (endpoint.description) { pane.appendChild(h('p', { class: 'description', text: endpoint.description })); }

        if (endpoint.notes && endpoint.notes.length) {
            pane.appendChild(h('div', { class: 'notes' },
                h('strong', { text: 'Why this is uncertain' }),
                h('ul', null, endpoint.notes.map((n) => h('li', { text: n })))));
        }

        // Source & provenance
        const sourceRows = [];
        if (endpoint.source) { sourceRows.push(sourceLink(endpoint, frameworkLabel(endpoint))); }
        for (const other of endpoint.corroboratedBy || []) {
            sourceRows.push(sourceLink({ id: endpoint.id, source: other.location }, (FRAMEWORK_LABELS[other.framework] || other.framework) + ' (corroborates)', other.location));
        }
        if (sourceRows.length) { pane.appendChild(section('Source', sourceRows)); }
        if (endpoint.corroboratedBy && endpoint.corroboratedBy.length) {
            pane.appendChild(h('p', { class: 'hint', text: 'Specification and source code agree on this route. This is a static match; it does not prove the running server exposes it.' }));
        }

        if (endpoint.operationId) { pane.appendChild(h('p', { class: 'hint', text: 'operationId: ' + endpoint.operationId })); }

        // Parameters
        if (endpoint.parameters.length) {
            pane.appendChild(section('Parameters', table(['Name', 'In', 'Required', 'Description / type'],
                endpoint.parameters.map((p) => [p.name, p.location, p.required ? 'yes' : 'no',
                    (p.description ? p.description + ' ' : '') + (p.schema && p.schema.type ? '(' + p.schema.type + ')' : '')]))));
        }

        // Request body
        if (endpoint.requestBody) {
            pane.appendChild(section('Request body',
                h('p', { text: (endpoint.requestBody.required ? 'Required' : 'Optional') + (endpoint.requestBody.contentType ? ' · ' + endpoint.requestBody.contentType : '') }),
                schemaView(endpoint.requestBody.schema)));
        }

        // Responses
        if (endpoint.responses.length) {
            pane.appendChild(section('Responses', endpoint.responses.map((r) =>
                h('div', { class: 'response-def' },
                    h('strong', { text: String(r.statusCode) }), ' ' + (r.description || ''),
                    r.contentType ? h('span', { class: 'hint', text: ' · ' + r.contentType }) : null,
                    schemaView(r.schema)))));
        }

        pane.appendChild(renderTryIt(endpoint));
    }

    function sourceLink(endpoint, label, location) {
        const loc = location || endpoint.source;
        const text = loc.filePath + (loc.line ? ':' + loc.line : '') + (loc.handlerName ? ' · ' + loc.handlerName : '');
        return h('div', { class: 'source-row' },
            h('span', { class: 'hint', text: label + ': ' }),
            h('button', {
                class: 'link', text: text, title: 'Open in editor',
                onclick: () => post({ type: 'openSource', id: endpoint.id, filePath: loc.filePath, line: loc.line })
            }));
    }

    // ---------- try it ----------

    function getForm(endpoint) {
        if (!forms.has(endpoint.id)) {
            const queryRows = endpoint.parameters.filter((p) => p.location === 'query').map((p) => ({ name: p.name, value: '' }));
            const headerLines = endpoint.parameters.filter((p) => p.location === 'header').map((p) => p.name + ': ').join('\n');
            const contentType = endpoint.requestBody && endpoint.requestBody.contentType;
            forms.set(endpoint.id, {
                baseUrl: state.baseUrl || state.defaults.baseUrl,
                pathParams: {},
                query: queryRows.length ? queryRows : [{ name: '', value: '' }],
                headers: (contentType ? 'Content-Type: ' + contentType + '\n' : '') + headerLines,
                body: ''
            });
        }
        return forms.get(endpoint.id);
    }

    function parseHeaders(text) {
        const result = [];
        for (const line of text.split(/\r?\n/)) {
            const index = line.indexOf(':');
            if (index > 0) { result.push({ name: line.slice(0, index).trim(), value: line.slice(index + 1).trim() }); }
        }
        return result;
    }

    function renderTryIt(endpoint) {
        const form = getForm(endpoint);
        const pathNames = [...endpoint.path.matchAll(/\{([^{}]+)\}/g)].map((m) => m[1]);
        const hasBody = endpoint.method !== 'GET' && endpoint.method !== 'HEAD';
        const isSending = sending.has(endpoint.id);

        const baseInput = h('input', { type: 'text', value: form.baseUrl, spellcheck: 'false', 'aria-label': 'Base URL',
            oninput: (e) => { form.baseUrl = e.target.value; state.baseUrl = e.target.value; vscode.setState({ baseUrl: state.baseUrl }); } });

        const pathInputs = pathNames.map((name) => h('label', { class: 'field' }, h('span', { text: name }),
            h('input', { type: 'text', value: form.pathParams[name] || '', spellcheck: 'false', oninput: (e) => { form.pathParams[name] = e.target.value; } })));

        const queryBox = h('div', { class: 'kv' });
        const renderQuery = () => {
            queryBox.textContent = '';
            form.query.forEach((row, i) => queryBox.appendChild(h('div', { class: 'kv-row' },
                h('input', { type: 'text', placeholder: 'name', value: row.name, spellcheck: 'false', oninput: (e) => { row.name = e.target.value; } }),
                h('input', { type: 'text', placeholder: 'value', value: row.value, spellcheck: 'false', oninput: (e) => { row.value = e.target.value; } }),
                h('button', { class: 'icon', title: 'Remove', text: '×', onclick: () => { form.query.splice(i, 1); renderQuery(); } }))));
            queryBox.appendChild(h('button', { class: 'secondary small', text: '+ Add query parameter', onclick: () => { form.query.push({ name: '', value: '' }); renderQuery(); } }));
        };
        renderQuery();

        const headers = h('textarea', { rows: '3', spellcheck: 'false', placeholder: 'Header-Name: value (one per line)', 'aria-label': 'Headers',
            oninput: (e) => { form.headers = e.target.value; } });
        headers.value = form.headers;

        const body = h('textarea', { rows: '8', spellcheck: 'false', placeholder: hasBody ? 'Request body' : 'This method does not send a body', 'aria-label': 'Request body',
            disabled: !hasBody, oninput: (e) => { form.body = e.target.value; } });
        body.value = form.body;

        const fillExample = hasBody && endpoint.requestBody && endpoint.requestBody.schema
            ? h('button', { class: 'secondary small', text: 'Fill example from schema', onclick: () => {
                form.body = pretty(schemaSkeleton(endpoint.requestBody.schema, 0), 4000); body.value = form.body; } })
            : null;

        const sendButton = h('button', { class: 'primary', text: isSending ? 'Sending…' : 'Send request', disabled: isSending || !state.trusted,
            onclick: () => {
                post({ type: 'send', id: endpoint.id, baseUrl: form.baseUrl, pathParams: form.pathParams, query: form.query,
                    headers: parseHeaders(form.headers), body: hasBody ? form.body : '' });
            } });
        const cancelButton = h('button', { class: 'secondary', text: 'Cancel', disabled: !isSending, onclick: () => post({ type: 'cancel', id: endpoint.id }) });

        return h('section', { class: 'section try-it' },
            h('h3', { text: 'Try it' }),
            state.trusted ? null : h('div', { class: 'notes', text: 'Requests are disabled because this workspace is not trusted. Trust the workspace to send requests.' }),
            h('p', { class: 'hint', text: 'Nothing is sent until you press Send. Headers and bodies are kept in memory only and are never logged or saved.' }),
            h('label', { class: 'field wide' }, h('span', { text: 'Base URL' }), baseInput),
            pathInputs.length ? h('div', { class: 'fields' }, pathInputs) : null,
            h('div', { class: 'field wide' }, h('span', { text: 'Query parameters' }), queryBox),
            h('label', { class: 'field wide' }, h('span', { text: 'Headers' }), headers),
            h('label', { class: 'field wide' }, h('span', { text: 'Body' }), body, fillExample),
            h('div', { class: 'actions' }, sendButton, cancelButton),
            h('div', { id: 'response-area' }, renderResponse(endpoint.id)));
    }

    function statusClass(status) { return status >= 500 ? 's5' : status >= 400 ? 's4' : status >= 300 ? 's3' : 's2'; }

    function renderResponse(id) {
        const entry = responses.get(id);
        if (!entry) { return null; }
        if (entry.error) {
            return h('div', { class: 'result error' }, h('strong', { text: 'Request not completed' }), h('p', { text: entry.error }));
        }
        const r = entry.result;
        let bodyText = r.body;
        try { bodyText = JSON.stringify(JSON.parse(r.body), null, 2); } catch (e) { /* not JSON */ }
        return h('div', { class: 'result' },
            h('div', { class: 'status ' + statusClass(r.status) },
                h('strong', { text: r.status + ' ' + r.statusText }),
                h('span', { class: 'hint', text: ' · ' + r.durationMs + ' ms · ' + r.sizeBytes + ' bytes' })),
            h('details', null, h('summary', { text: 'Response headers (' + r.headers.length + ')' }),
                h('pre', { text: r.headers.map((p) => p[0] + ': ' + p[1]).join('\n') })),
            r.bodyTruncated ? h('p', { class: 'hint', text: 'Body truncated to the first 1 MB.' }) : null,
            h('pre', { class: 'body', text: bodyText || '(empty body)' }));
    }

    // ---------- messages ----------

    window.addEventListener('message', (event) => {
        const msg = event.data;
        switch (msg.type) {
            case 'scanning':
                state.scanning = Boolean(msg.value);
                renderToolbar();
                renderList();
                break;
            case 'state':
                state.endpoints = msg.endpoints || [];
                state.warnings = msg.warnings || [];
                state.sourceFiles = msg.sourceFiles || [];
                state.discoveredAt = msg.discoveredAt;
                state.trusted = Boolean(msg.trusted);
                state.defaults = msg.defaults || state.defaults;
                state.loaded = true;
                if (!state.endpoints.some((e) => e.id === state.selectedId)) { state.selectedId = undefined; }
                renderToolbar(); renderWarnings(); renderList(); renderDetail();
                break;
            case 'sending':
                sending.add(msg.id);
                refreshIfSelected(msg.id);
                break;
            case 'response':
                sending.delete(msg.id);
                responses.set(msg.id, { result: msg.result });
                refreshIfSelected(msg.id);
                break;
            case 'requestError':
                sending.delete(msg.id);
                responses.set(msg.id, { error: msg.message });
                refreshIfSelected(msg.id);
                break;
            case 'requestDeclined':
                sending.delete(msg.id);
                refreshIfSelected(msg.id);
                break;
        }
    });

    function refreshIfSelected(id) { if (id === state.selectedId) { renderDetail(); } }

    // ---------- wiring ----------

    $('filter').addEventListener('input', (e) => { state.filter = e.target.value; renderList(); });
    $('rescan').addEventListener('click', () => post({ type: 'rescan' }));
    $('add-spec').addEventListener('click', () => post({ type: 'selectSpec' }));

    renderToolbar(); renderList(); renderDetail();
    post({ type: 'ready' });
})();
