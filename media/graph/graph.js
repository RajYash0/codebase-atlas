/* Codebase Atlas - Architecture Graph webview.
 *
 * Plain JavaScript (no bundler). The extension host sends a GraphModel
 * (see src/graph/graphModel.ts); everything below is presentation:
 * layout, interaction, search, export.
 */
(function () {
    'use strict';

    const vscode = acquireVsCodeApi();
    const SVG_NS = 'http://www.w3.org/2000/svg';

    const MIN_K = 0.04;
    const MAX_K = 4;
    const CARD_H = 34;
    const GROUP_W = 210;
    const GROUP_H = 68;
    const LANE_PAD = 22;
    const LANE_HEAD = 42;
    const FORCE_LIMIT = 700;

    const $ = id => document.getElementById(id);

    // ------------------------------------------------------------------
    // Small helpers
    // ------------------------------------------------------------------

    function svgEl(tag, attrs, parent) {
        const node = document.createElementNS(SVG_NS, tag);
        if (attrs) {
            for (const key of Object.keys(attrs)) {
                node.setAttribute(key, String(attrs[key]));
            }
        }
        if (parent) { parent.appendChild(node); }
        return node;
    }

    function el(tag, props, children) {
        const node = document.createElement(tag);
        if (props) {
            for (const key of Object.keys(props)) {
                const value = props[key];
                if (value === undefined || value === null) { continue; }
                if (key === 'class') { node.className = value; }
                else if (key === 'text') { node.textContent = value; }
                else if (key === 'onclick') { node.addEventListener('click', value); }
                else if (key === 'style') { node.setAttribute('style', value); }
                else { node.setAttribute(key, String(value)); }
            }
        }
        for (const child of children || []) {
            if (child) { node.appendChild(child); }
        }
        return node;
    }

    const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
    const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many || one + 's');

    function truncate(text, max) {
        return text.length <= max ? text : text.slice(0, Math.max(1, max - 1)) + '…';
    }

    function truncateStart(text, max) {
        return text.length <= max ? text : '…' + text.slice(text.length - Math.max(1, max - 1));
    }

    // ------------------------------------------------------------------
    // State
    // ------------------------------------------------------------------

    const saved = vscode.getState() || {};

    const state = {
        model: null,
        groupBy: saved.groupBy || null,
        layout: saved.layout === 'force' ? 'force' : 'layered',
        direction: saved.direction === 'TB' ? 'TB' : 'LR',
        depth: saved.depth === 'transitive' ? 'transitive' : 'direct',
        cyclesOnly: false,
        showPath: false,
        isolate: false,
        search: '',
        selected: null,
        hover: null,
        hidden: new Set(),
        collapsed: new Set(),
        detailsOpen: true
    };

    let idx = null;       // model-level indexes
    let view = null;      // current view graph
    let transform = { x: 0, y: 0, k: 1 };
    let userMovedCamera = false;
    let layers = null;    // svg layer groups
    let dom = null;       // dom lookups for current render
    let matches = new Set();
    let matchCursor = -1;
    let sim = null;
    let hintTimer = null;

    function persist() {
        vscode.setState({
            groupBy: state.groupBy,
            layout: state.layout,
            direction: state.direction,
            depth: state.depth
        });
    }

    // ------------------------------------------------------------------
    // Model indexes
    // ------------------------------------------------------------------

    function indexModel(model) {
        const byId = new Map();
        const out = new Map();
        const inc = new Map();

        for (const node of model.nodes) {
            byId.set(node.id, node);
            out.set(node.id, []);
            inc.set(node.id, []);
        }
        for (const edge of model.edges) {
            out.get(edge.source).push(edge.target);
            inc.get(edge.target).push(edge.source);
        }

        const groupMaps = { project: new Map(), folder: new Map() };
        for (const group of model.groups.project) { groupMaps.project.set(group.id, group); }
        for (const group of model.groups.folder) { groupMaps.folder.set(group.id, group); }

        return { byId, out, inc, groupMaps };
    }

    const groupKeyOf = node => (state.groupBy === 'folder' ? node.folder : node.group);
    const groupList = () => state.model.groups[state.groupBy];
    const groupById = id => idx.groupMaps[state.groupBy].get(id);

    function reach(adjacency, start, maxDepth) {
        const seen = new Set([start]);
        let frontier = [start];
        let depth = 0;

        while (frontier.length > 0 && depth < maxDepth) {
            const next = [];
            for (const id of frontier) {
                for (const other of adjacency.get(id) || []) {
                    if (!seen.has(other)) {
                        seen.add(other);
                        next.push(other);
                    }
                }
            }
            frontier = next;
            depth++;
        }

        seen.delete(start);
        return seen;
    }

    // ------------------------------------------------------------------
    // View building (filters, collapsed groups, aggregated links)
    // ------------------------------------------------------------------

    function neighbourhood(id) {
        const depth = state.depth === 'transitive' ? Infinity : 1;
        const set = reach(idx.out, id, depth);
        for (const other of reach(idx.inc, id, depth)) { set.add(other); }
        set.add(id);
        return set;
    }

    function buildView() {
        const model = state.model;
        let allowed = null;

        if (state.isolate && state.selected && idx.byId.has(state.selected)) {
            allowed = neighbourhood(state.selected);
        }

        const vertices = [];
        const vmap = new Map();
        const memberCount = new Map();

        const vertexIdOf = node => {
            const gid = groupKeyOf(node);
            return state.collapsed.has(gid) ? 'g:' + gid : node.id;
        };

        const visibleNode = node => {
            if (state.hidden.has(groupKeyOf(node))) { return false; }
            if (state.cyclesOnly && !node.inCycle) { return false; }
            if (allowed && !allowed.has(node.id)) { return false; }
            return true;
        };

        for (const node of model.nodes) {
            if (!visibleNode(node)) { continue; }

            const gid = groupKeyOf(node);
            const vid = vertexIdOf(node);

            if (vmap.has(vid)) {
                if (vid.startsWith('g:')) {
                    memberCount.set(vid, memberCount.get(vid) + 1);
                }
                continue;
            }

            const group = groupById(gid);
            const vertex = vid.startsWith('g:')
                ? {
                    id: vid, kind: 'group', group: gid, label: group ? group.name : gid,
                    color: group ? group.color : '#888', w: GROUP_W, h: GROUP_H,
                    x: 0, y: 0, inCycle: false, count: 1
                }
                : {
                    id: vid, kind: 'node', group: gid, node,
                    label: node.label, color: group ? group.color : '#888',
                    w: 0, h: CARD_H, x: 0, y: 0, inCycle: node.inCycle
                };

            vertex.w = vertex.kind === 'group' ? GROUP_W : measureNode(vertex);
            vmap.set(vid, vertex);
            vertices.push(vertex);

            if (vertex.kind === 'group') { memberCount.set(vid, 1); }
        }

        for (const [vid, count] of memberCount) { vmap.get(vid).count = count; }

        const linkMap = new Map();
        for (const edge of model.edges) {
            const s = idx.byId.get(edge.source);
            const t = idx.byId.get(edge.target);
            if (!visibleNode(s) || !visibleNode(t)) { continue; }
            if (state.cyclesOnly && !edge.inCycle) { continue; }

            const vs = vertexIdOf(s);
            const vt = vertexIdOf(t);
            if (vs === vt) { continue; }

            const key = vs + '>' + vt;
            let link = linkMap.get(key);
            if (!link) {
                link = { id: key, s: vs, t: vt, count: 0, inCycle: false };
                linkMap.set(key, link);
            }
            link.count++;
            if (edge.inCycle) { link.inCycle = true; }
        }

        const links = [...linkMap.values()];
        const out = new Map(vertices.map(v => [v.id, []]));
        const inc = new Map(vertices.map(v => [v.id, []]));

        for (const link of links) {
            out.get(link.s).push(link.t);
            inc.get(link.t).push(link.s);
        }

        view = { vertices, vmap, links, out, inc };
    }

    function measureNode(vertex) {
        const text = state.showPath && vertex.node.dir
            ? truncateStart(vertex.node.dir + '/' + vertex.label, 38)
            : truncate(vertex.label, 34);
        return clamp(Math.round(text.length * 6.7 + 54), 104, 300);
    }

    function nodeText(vertex) {
        return state.showPath && vertex.node.dir
            ? truncateStart(vertex.node.dir + '/' + vertex.label, 38)
            : truncate(vertex.label, 34);
    }

    // ------------------------------------------------------------------
    // Layered layout
    // ------------------------------------------------------------------

    function layerLane(vs, intra) {
        const n = vs.length;
        const position = new Map(vs.map((v, i) => [v.id, i]));
        const out = vs.map(() => []);
        const inc = vs.map(() => []);

        for (const link of intra) {
            out[position.get(link.s)].push(position.get(link.t));
            inc[position.get(link.t)].push(position.get(link.s));
        }

        // Break cycles by ignoring DFS back edges.
        const mark = new Uint8Array(n);
        const back = new Set();
        const roots = [...vs.keys()].sort((a, b) =>
            inc[a].length - inc[b].length || vs[a].label.localeCompare(vs[b].label));

        for (const root of roots) {
            if (mark[root] !== 0) { continue; }
            const stack = [[root, 0]];
            mark[root] = 1;
            while (stack.length > 0) {
                const frame = stack[stack.length - 1];
                const list = out[frame[0]];
                if (frame[1] < list.length) {
                    const next = list[frame[1]++];
                    if (mark[next] === 0) { mark[next] = 1; stack.push([next, 0]); }
                    else if (mark[next] === 1) { back.add(frame[0] + '>' + next); }
                } else {
                    mark[frame[0]] = 2;
                    stack.pop();
                }
            }
        }

        const fwdOut = vs.map((_, i) => out[i].filter(t => !back.has(i + '>' + t)));
        const fwdIn = vs.map(() => []);
        fwdOut.forEach((list, i) => list.forEach(t => fwdIn[t].push(i)));

        const layerOf = new Int32Array(n);
        const indegree = fwdIn.map(list => list.length);
        const queue = [];
        indegree.forEach((d, i) => { if (d === 0) { queue.push(i); } });

        while (queue.length > 0) {
            const u = queue.shift();
            for (const w of fwdOut[u]) {
                layerOf[w] = Math.max(layerOf[w], layerOf[u] + 1);
                if (--indegree[w] === 0) { queue.push(w); }
            }
        }

        const count = n === 0 ? 0 : Math.max(...layerOf) + 1;
        const layerList = Array.from({ length: count }, () => []);
        [...vs.keys()]
            .sort((a, b) => vs[a].label.localeCompare(vs[b].label))
            .forEach(i => layerList[layerOf[i]].push(i));

        // Barycentre sweeps to reduce edge crossings.
        const slot = new Float64Array(n);
        const refresh = () => layerList.forEach(list =>
            list.forEach((i, at) => { slot[i] = (at + 0.5) / list.length; }));
        refresh();

        const sweep = (order, neighbours) => {
            for (const l of order) {
                const list = layerList[l];
                const score = new Map();
                for (const i of list) {
                    const near = neighbours[i];
                    score.set(i, near.length === 0
                        ? slot[i]
                        : near.reduce((sum, o) => sum + slot[o], 0) / near.length);
                }
                list.sort((a, b) => score.get(a) - score.get(b));
                list.forEach((i, at) => { slot[i] = (at + 0.5) / list.length; });
            }
        };

        for (let pass = 0; pass < 4; pass++) {
            sweep([...Array(count).keys()].slice(1), fwdIn);
            sweep([...Array(count).keys()].slice(0, -1).reverse(), fwdOut);
        }

        return layerList.map(list => list.map(i => vs[i]));
    }

    function layoutLane(vs, intra) {
        const horizontal = state.direction === 'LR';
        const layerList = layerLane(vs, intra);
        const maxPerLine = horizontal ? 13 : 7;
        const gapAlong = horizontal ? 96 : 64;
        const gapAcross = horizontal ? 14 : 30;
        const subGap = 36;

        const ea = v => (horizontal ? v.w : v.h);
        const eb = v => (horizontal ? v.h : v.w);

        const metrics = layerList.map(list => {
            const cols = Math.max(1, Math.ceil(list.length / maxPerLine));
            const perCol = Math.ceil(list.length / cols);
            const columns = [];
            for (let c = 0; c < cols; c++) { columns.push(list.slice(c * perCol, (c + 1) * perCol)); }
            const colAlong = Math.max(...list.map(ea));
            const span = Math.max(...columns.map(col =>
                col.reduce((sum, v) => sum + eb(v), 0) + (col.length - 1) * gapAcross));
            return { columns, colAlong, span, thickness: cols * colAlong + (cols - 1) * subGap };
        });

        const lanespan = Math.max(0, ...metrics.map(m => m.span));
        let along = 0;

        for (const m of metrics) {
            m.columns.forEach((col, c) => {
                const colSpan = col.reduce((sum, v) => sum + eb(v), 0) + (col.length - 1) * gapAcross;
                let across = (lanespan - colSpan) / 2;
                const base = along + c * (m.colAlong + subGap);

                for (const v of col) {
                    const a = base + (m.colAlong - ea(v)) / 2;
                    if (horizontal) { v.x = a; v.y = across; } else { v.x = across; v.y = a; }
                    across += eb(v) + gapAcross;
                }
            });
            along += m.thickness + gapAlong;
        }

        const length = Math.max(0, along - gapAlong);
        return horizontal ? { w: length, h: lanespan } : { w: lanespan, h: length };
    }

    function layeredLayout() {
        const lanes = new Map();
        for (const v of view.vertices) {
            v.x = 0;
            v.y = 0;
            if (!lanes.has(v.group)) { lanes.set(v.group, []); }
            lanes.get(v.group).push(v);
        }

        const items = [];

        for (const [gid, vs] of lanes) {
            if (vs.length === 1 && vs[0].kind === 'group') {
                items.push({ gid, vs, w: vs[0].w, h: vs[0].h, ox: 0, oy: 0 });
                continue;
            }

            const ids = new Set(vs.map(v => v.id));
            const intra = view.links.filter(l => ids.has(l.s) && ids.has(l.t));
            const size = layoutLane(vs, intra);
            items.push({
                gid, vs,
                w: size.w + LANE_PAD * 2,
                h: size.h + LANE_PAD + LANE_HEAD,
                ox: LANE_PAD, oy: LANE_HEAD
            });
        }

        items.sort((a, b) => b.w * b.h - a.w * a.h);

        const gap = 56;
        const area = items.reduce((sum, item) => sum + (item.w + gap) * (item.h + gap), 0);
        const widest = Math.max(0, ...items.map(item => item.w));
        const rowWidth = Math.max(widest, Math.sqrt(area) * 1.55);

        let x = 0;
        let y = 0;
        let rowHeight = 0;

        for (const item of items) {
            if (x > 0 && x + item.w > rowWidth) {
                x = 0;
                y += rowHeight + gap;
                rowHeight = 0;
            }
            for (const v of item.vs) {
                v.x += x + item.ox;
                v.y += y + item.oy;
            }
            x += item.w + gap;
            rowHeight = Math.max(rowHeight, item.h);
        }
    }

    // ------------------------------------------------------------------
    // Force layout
    // ------------------------------------------------------------------

    function stopSim() {
        if (sim && sim.frame) { cancelAnimationFrame(sim.frame); }
        sim = null;
    }

    function startForce(fitWhenDone) {
        stopSim();
        const vs = view.vertices;

        // Seed: group centres on a ring, members on a spiral around their centre.
        const groupIds = [...new Set(vs.map(v => v.group))];
        const ring = groupIds.length > 1 ? 240 + 48 * Math.sqrt(vs.length) : 0;
        const counters = new Map();
        const bodies = vs.map(v => {
            const gi = groupIds.indexOf(v.group);
            const angle = (gi / groupIds.length) * Math.PI * 2;
            const j = counters.get(v.group) || 0;
            counters.set(v.group, j + 1);
            const spiral = 62 * Math.sqrt(j + 1);
            const theta = j * 2.399963;
            return {
                v,
                x: Math.cos(angle) * ring + Math.cos(theta) * spiral,
                y: Math.sin(angle) * ring + Math.sin(theta) * spiral,
                vx: 0, vy: 0, fixed: false
            };
        });
        const byId = new Map(bodies.map(b => [b.v.id, b]));
        const springs = view.links.map(l => [byId.get(l.s), byId.get(l.t)]);

        sim = { bodies, byId, springs, alpha: 1, frame: 0, fitWhenDone };

        const step = () => {
            if (!sim) { return; }
            tickForce(sim);
            updateGeometry();
            sim.alpha *= 0.972;

            if (sim.alpha < 0.012) {
                const finishedFit = sim.fitWhenDone;
                sim = null;
                if (finishedFit && !userMovedCamera) { fit(true); }
                return;
            }
            sim.frame = requestAnimationFrame(step);
        };

        sim.frame = requestAnimationFrame(step);
        return true;
    }

    function tickForce(s) {
        const { bodies, springs, alpha } = s;
        const n = bodies.length;

        for (let i = 0; i < n; i++) {
            const a = bodies[i];
            for (let j = i + 1; j < n; j++) {
                const b = bodies[j];
                let dx = a.x - b.x;
                let dy = a.y - b.y;
                let d2 = dx * dx + dy * dy;
                if (d2 > 640000) { continue; }
                if (d2 < 1) { dx = Math.random() - 0.5; dy = Math.random() - 0.5; d2 = 1; }
                const force = (9000 * alpha) / d2;
                a.vx += dx * force; a.vy += dy * force;
                b.vx -= dx * force; b.vy -= dy * force;
            }
        }

        for (const [a, b] of springs) {
            const dx = b.x - a.x;
            const dy = b.y - a.y;
            const d = Math.sqrt(dx * dx + dy * dy) || 1;
            const rest = 110 + (a.v.w + b.v.w) / 6;
            const pull = ((d - rest) / d) * 0.09 * alpha * 2;
            a.vx += dx * pull; a.vy += dy * pull;
            b.vx -= dx * pull; b.vy -= dy * pull;
        }

        // Pull members of a group towards their group's centre so clusters form.
        const centres = new Map();
        for (const body of bodies) {
            const c = centres.get(body.v.group) || { x: 0, y: 0, n: 0 };
            c.x += body.x; c.y += body.y; c.n++;
            centres.set(body.v.group, c);
        }
        // Keep different groups from piling on top of each other.
        const clusters = [...centres.entries()].map(([id, c]) => ({
            id, x: c.x / c.n, y: c.y / c.n, r: 55 * Math.sqrt(c.n) + 60
        }));
        const kick = new Map();
        for (let i = 0; i < clusters.length; i++) {
            for (let j = i + 1; j < clusters.length; j++) {
                const a = clusters[i];
                const b = clusters[j];
                let dx = b.x - a.x;
                let dy = b.y - a.y;
                const d = Math.sqrt(dx * dx + dy * dy) || 1;
                const overlap = a.r + b.r - d;
                if (overlap > 0) {
                    dx /= d; dy /= d;
                    const push = overlap * 0.12 * alpha;
                    const ka = kick.get(a.id) || { x: 0, y: 0 };
                    const kb = kick.get(b.id) || { x: 0, y: 0 };
                    ka.x -= dx * push; ka.y -= dy * push;
                    kb.x += dx * push; kb.y += dy * push;
                    kick.set(a.id, ka); kick.set(b.id, kb);
                }
            }
        }

        for (const body of bodies) {
            const k = kick.get(body.v.group);
            if (k) { body.vx += k.x; body.vy += k.y; }
            const c = centres.get(body.v.group);
            if (c.n > 1) {
                body.vx += (c.x / c.n - body.x) * 0.075 * alpha;
                body.vy += (c.y / c.n - body.y) * 0.075 * alpha;
            }
            body.vx -= body.x * 0.006 * alpha;
            body.vy -= body.y * 0.006 * alpha;
        }

        for (const body of bodies) {
            if (body.fixed) { body.vx = 0; body.vy = 0; continue; }
            body.vx *= 0.58; body.vy *= 0.58;
            body.x += clamp(body.vx, -60, 60);
            body.y += clamp(body.vy, -60, 60);
        }

        // Rectangular collision.
        for (let i = 0; i < n; i++) {
            const a = bodies[i];
            for (let j = i + 1; j < n; j++) {
                const b = bodies[j];
                const ox = (a.v.w + b.v.w) / 2 + 16 - Math.abs(a.x - b.x);
                if (ox <= 0) { continue; }
                const oy = (a.v.h + b.v.h) / 2 + 12 - Math.abs(a.y - b.y);
                if (oy <= 0) { continue; }
                if (ox < oy) {
                    const push = ox / 2 * (a.x < b.x ? -1 : 1);
                    if (!a.fixed) { a.x += push; }
                    if (!b.fixed) { b.x -= push; }
                } else {
                    const push = oy / 2 * (a.y < b.y ? -1 : 1);
                    if (!a.fixed) { a.y += push; }
                    if (!b.fixed) { b.y -= push; }
                }
            }
        }

        for (const body of bodies) {
            body.v.x = body.x - body.v.w / 2;
            body.v.y = body.y - body.v.h / 2;
        }
    }

    // ------------------------------------------------------------------
    // Rendering
    // ------------------------------------------------------------------

    function ensureSvg() {
        const host = $('graph');
        if (layers) { return; }

        const svg = svgEl('svg', { role: 'img', 'aria-label': 'Source file dependency graph' });
        const defs = svgEl('defs', null, svg);

        for (const [id, className] of [
            ['arrow', ''], ['arrow-out', ''], ['arrow-in', ''], ['arrow-cycle', '']
        ]) {
            const marker = svgEl('marker', {
                id, viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 9,
                markerHeight: 9, orient: 'auto-start-reverse', markerUnits: 'userSpaceOnUse'
            }, defs);
            svgEl('path', { d: 'M0,1 L9,5 L0,9 z', class: className }, marker);
        }

        const viewport = svgEl('g', { id: 'viewport' }, svg);
        layers = {
            svg,
            viewport,
            lanes: svgEl('g', { class: 'lanes' }, viewport),
            edges: svgEl('g', { class: 'edges' }, viewport),
            labels: svgEl('g', { class: 'edge-labels' }, viewport),
            nodes: svgEl('g', { class: 'nodes' }, viewport)
        };

        host.appendChild(svg);
    }

    function render() {
        ensureSvg();
        for (const key of ['lanes', 'edges', 'labels', 'nodes']) { layers[key].replaceChildren(); }

        dom = { nodes: new Map(), edges: new Map(), labels: new Map(), lanes: new Map() };

        // Lanes
        const laneGroups = new Map();
        for (const v of view.vertices) {
            if (v.kind === 'node') {
                if (!laneGroups.has(v.group)) { laneGroups.set(v.group, []); }
                laneGroups.get(v.group).push(v);
            }
        }

        for (const [gid, vs] of laneGroups) {
            const group = groupById(gid);
            const g = svgEl('g', { class: 'lane' }, layers.lanes);
            g.style.setProperty('--lane', group ? group.color : '#888');

            const rect = svgEl('rect', { rx: 14 }, g);
            const title = svgEl('text', { class: 'lane-title' }, g);
            title.textContent = group ? truncate(group.name, 40) : gid;
            const sub = svgEl('text', { class: 'lane-sub' }, g);
            sub.textContent = plural(vs.length, 'file') +
                (group && group.ecosystem !== 'unknown' && state.groupBy === 'project'
                    ? ' · ' + group.ecosystem : '');

            const toggle = svgEl('g', { class: 'lane-toggle', role: 'button',
                'aria-label': 'Collapse ' + (group ? group.name : gid) }, g);
            svgEl('rect', { width: 24, height: 24, rx: 6 }, toggle);
            const glyph = svgEl('text', { x: 12, y: 12 }, toggle);
            glyph.textContent = '⊟';
            const tip = svgEl('title', null, toggle);
            tip.textContent = 'Collapse group';
            toggle.addEventListener('pointerdown', event => event.stopPropagation());
            toggle.addEventListener('click', event => {
                event.stopPropagation();
                toggleCollapse(gid);
            });

            dom.lanes.set(gid, { g, rect, title, sub, toggle, vs });
        }

        // Edges (drawn before nodes)
        for (const link of view.links) {
            const path = svgEl('path', { class: 'edge' + (link.inCycle ? ' cycle' : '') }, layers.edges);
            path.setAttribute('marker-end', link.inCycle ? 'url(#arrow-cycle)' : 'url(#arrow)');
            if (link.count > 1) { path.style.strokeWidth = String(clamp(1.2 + Math.log2(link.count), 1.4, 5)); }

            const s = view.vmap.get(link.s);
            const t = view.vmap.get(link.t);
            const tip = svgEl('title', null, path);
            tip.textContent = (s.kind === 'node' ? s.node.id : s.label) + '  →  ' +
                (t.kind === 'node' ? t.node.id : t.label) +
                (link.count > 1 ? '  (' + link.count + ' imports)' : '') +
                (link.inCycle ? '  — circular' : '');

            let label = null;
            if (link.count > 1) {
                label = svgEl('text', { class: 'edge-label' }, layers.labels);
                label.textContent = String(link.count);
            }
            dom.edges.set(link.id, { path, label });
        }

        // Nodes
        for (const v of view.vertices) {
            const g = v.kind === 'group' ? renderGroupVertex(v) : renderNodeVertex(v);
            layers.nodes.appendChild(g);
            dom.nodes.set(v.id, g);
        }

        updateGeometry();
        applyHighlight();
        renderLegend();
        renderInsights();
        renderDetails();
        $('empty').classList.toggle('show', view.vertices.length === 0);
        updateSubtitle();
    }

    function renderNodeVertex(v) {
        const g = svgEl('g', {
            class: 'node' + (v.inCycle ? ' cyclic' : ''), tabindex: 0, role: 'button',
            'aria-label': v.node.id, 'data-id': v.id
        });
        g.style.setProperty('--c', v.color);

        svgEl('rect', { class: 'card', width: v.w, height: v.h, rx: 9 }, g);
        svgEl('rect', { class: 'accent', x: 1.5, y: 7, width: 4, height: v.h - 14, rx: 2 }, g);

        const text = svgEl('text', { x: 16, y: v.h / 2 + 0.5 }, g);
        text.textContent = nodeText(v);

        if (v.node.ext) {
            const ext = svgEl('text', { class: 'ext', x: v.w - 10, y: v.h / 2 + 0.5 }, g);
            ext.textContent = v.node.ext;
        }

        const tip = svgEl('title', null, g);
        tip.textContent = v.node.id + '\n' + plural(v.node.outDegree, 'import') + ' · imported by ' +
            v.node.inDegree + (v.node.inCycle ? '\nPart of a circular dependency' : '');

        g.addEventListener('keydown', event => {
            if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                selectVertex(v.id, false);
            } else if (event.key === 'Enter' && event.shiftKey) {
                event.preventDefault();
                openVertex(v);
            }
        });
        g.addEventListener('mouseenter', () => { state.hover = v.id; if (!state.selected) { applyHighlight(); } });
        g.addEventListener('mouseleave', () => { state.hover = null; if (!state.selected) { applyHighlight(); } });
        return g;
    }

    function renderGroupVertex(v) {
        const g = svgEl('g', {
            class: 'node group', tabindex: 0, role: 'button',
            'aria-label': 'Group ' + v.label, 'data-id': v.id
        });
        g.style.setProperty('--c', v.color);

        svgEl('rect', { class: 'card', width: v.w, height: v.h, rx: 14 }, g);
        svgEl('rect', { class: 'accent', x: 1.5, y: 10, width: 5, height: v.h - 20, rx: 2.5 }, g);

        const name = svgEl('text', { class: 'g-name', x: 18, y: 25 }, g);
        name.textContent = truncate(v.label, 24);

        const outCount = view.out.get(v.id).length;
        const inCount = view.inc.get(v.id).length;
        const sub = svgEl('text', { class: 'g-sub', x: 18, y: 47 }, g);
        sub.textContent = plural(v.count, 'file') + ' · ' + outCount + ' out · ' + inCount + ' in';

        const plus = svgEl('text', { x: v.w - 16, y: 24, style: 'font-size:15px;text-anchor:middle;fill:var(--c)' }, g);
        plus.textContent = '⊞';

        const tip = svgEl('title', null, g);
        tip.textContent = v.label + ' — ' + plural(v.count, 'file') + '. Double-click to expand.';

        g.addEventListener('keydown', event => {
            if (event.key === 'Enter') { event.preventDefault(); selectVertex(v.id, false); }
        });
        g.addEventListener('mouseenter', () => { state.hover = v.id; if (!state.selected) { applyHighlight(); } });
        g.addEventListener('mouseleave', () => { state.hover = null; if (!state.selected) { applyHighlight(); } });
        return g;
    }

    // ------------------------------------------------------------------
    // Geometry
    // ------------------------------------------------------------------

    function edgePath(s, t) {
        const sx = s.x + s.w / 2;
        const sy = s.y + s.h / 2;
        const tx = t.x + t.w / 2;
        const ty = t.y + t.h / 2;
        const dx = tx - sx;
        const dy = ty - sy;

        let horizontal;
        if (state.layout === 'layered') { horizontal = state.direction === 'LR'; }
        else { horizontal = Math.abs(dx) * 0.7 >= Math.abs(dy); }

        if (horizontal) {
            const forward = dx >= 0;
            const x1 = forward ? s.x + s.w : s.x;
            const x2 = forward ? t.x : t.x + t.w;
            const y1 = sy;
            const y2 = ty;
            const o = clamp(Math.abs(x2 - x1) * 0.5, 36, 240) * (forward ? 1 : -1);
            return 'M' + x1 + ' ' + y1 + ' C' + (x1 + o) + ' ' + y1 + ',' + (x2 - o) + ' ' + y2 + ',' + x2 + ' ' + y2;
        }

        const forward = dy >= 0;
        const y1 = forward ? s.y + s.h : s.y;
        const y2 = forward ? t.y : t.y + t.h;
        const x1 = sx;
        const x2 = tx;
        const o = clamp(Math.abs(y2 - y1) * 0.5, 30, 200) * (forward ? 1 : -1);
        return 'M' + x1 + ' ' + y1 + ' C' + x1 + ' ' + (y1 + o) + ',' + x2 + ' ' + (y2 - o) + ',' + x2 + ' ' + y2;
    }

    function updateEdge(link) {
        const entry = dom.edges.get(link.id);
        if (!entry) { return; }
        const s = view.vmap.get(link.s);
        const t = view.vmap.get(link.t);
        entry.path.setAttribute('d', edgePath(s, t));
        if (entry.label) {
            entry.label.setAttribute('x', (s.x + s.w / 2 + t.x + t.w / 2) / 2);
            entry.label.setAttribute('y', (s.y + s.h / 2 + t.y + t.h / 2) / 2 - 4);
        }
    }

    function updateLanes() {
        for (const [gid, lane] of dom.lanes) {
            let minX = Infinity; let minY = Infinity; let maxX = -Infinity; let maxY = -Infinity;
            for (const v of lane.vs) {
                minX = Math.min(minX, v.x); minY = Math.min(minY, v.y);
                maxX = Math.max(maxX, v.x + v.w); maxY = Math.max(maxY, v.y + v.h);
            }
            const x = minX - LANE_PAD;
            const y = minY - LANE_HEAD;
            const w = maxX - minX + LANE_PAD * 2;
            const h = maxY - minY + LANE_HEAD + LANE_PAD;
            lane.rect.setAttribute('x', x); lane.rect.setAttribute('y', y);
            lane.rect.setAttribute('width', w); lane.rect.setAttribute('height', h);
            lane.title.setAttribute('x', x + 16); lane.title.setAttribute('y', y + 20);
            lane.sub.setAttribute('x', x + 16); lane.sub.setAttribute('y', y + 35);
            lane.toggle.setAttribute('transform', 'translate(' + (x + w - 34) + ' ' + (y + 8) + ')');
            lane.bbox = { x, y, w, h };
        }
    }

    function updateGeometry() {
        if (!dom) { return; }
        for (const v of view.vertices) {
            const g = dom.nodes.get(v.id);
            if (g) { g.setAttribute('transform', 'translate(' + v.x + ' ' + v.y + ')'); }
        }
        for (const link of view.links) { updateEdge(link); }
        updateLanes();
        scheduleMinimap();
    }

    function contentBounds(vertexIds) {
        let minX = Infinity; let minY = Infinity; let maxX = -Infinity; let maxY = -Infinity;
        const include = (x, y, w, h) => {
            minX = Math.min(minX, x); minY = Math.min(minY, y);
            maxX = Math.max(maxX, x + w); maxY = Math.max(maxY, y + h);
        };

        for (const v of view.vertices) {
            if (!vertexIds || vertexIds.has(v.id)) { include(v.x, v.y, v.w, v.h); }
        }
        if (!vertexIds && dom) {
            for (const lane of dom.lanes.values()) {
                if (lane.bbox) { include(lane.bbox.x, lane.bbox.y, lane.bbox.w, lane.bbox.h); }
            }
        }
        if (!isFinite(minX)) { return null; }
        return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
    }

    // ------------------------------------------------------------------
    // Camera
    // ------------------------------------------------------------------

    function stageSize() {
        const host = $('graph');
        return { w: host.clientWidth, h: host.clientHeight };
    }

    function applyTransform() {
        if (!layers) { return; }
        layers.viewport.setAttribute('transform',
            'translate(' + transform.x + ' ' + transform.y + ') scale(' + transform.k + ')');
        layers.svg.classList.toggle('lod-far', transform.k < 0.42);
        $('zoom-level').textContent = Math.round(transform.k * 100) + '%';
        scheduleMinimap();
    }

    let cameraAnimation = 0;

    function animateTo(target, duration) {
        cancelAnimationFrame(cameraAnimation);
        const from = { ...transform };
        const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        if (!duration || reduce) {
            transform = { ...target };
            applyTransform();
            return;
        }
        const start = performance.now();
        const frame = now => {
            const p = clamp((now - start) / duration, 0, 1);
            const e = 1 - Math.pow(1 - p, 3);
            transform = {
                x: from.x + (target.x - from.x) * e,
                y: from.y + (target.y - from.y) * e,
                k: from.k + (target.k - from.k) * e
            };
            applyTransform();
            if (p < 1) { cameraAnimation = requestAnimationFrame(frame); }
        };
        cameraAnimation = requestAnimationFrame(frame);
    }

    function fit(animate, vertexIds) {
        const bounds = contentBounds(vertexIds);
        const stage = stageSize();
        if (!bounds || stage.w < 50 || stage.h < 50) { return; }

        const pad = 48;
        const detailsWidth = state.detailsOpen && $('details').classList.contains('open')
            ? Math.min(320, stage.w * 0.46) + 12 : 0;
        const usableW = Math.max(120, stage.w - pad * 2 - detailsWidth);
        const usableH = Math.max(120, stage.h - pad * 2);
        const k = clamp(Math.min(usableW / bounds.w, usableH / bounds.h), MIN_K, vertexIds ? 1.25 : 1.1);

        animateTo({
            k,
            x: pad + (usableW - bounds.w * k) / 2 - bounds.x * k,
            y: pad + (usableH - bounds.h * k) / 2 - bounds.y * k
        }, animate ? 380 : 0);
    }

    function centerOn(vertex, k) {
        const stage = stageSize();
        const detailsWidth = $('details').classList.contains('open') ? Math.min(320, stage.w * 0.46) : 0;
        const nextK = k || Math.max(transform.k, 0.8);
        animateTo({
            k: nextK,
            x: (stage.w - detailsWidth) / 2 - (vertex.x + vertex.w / 2) * nextK,
            y: stage.h / 2 - (vertex.y + vertex.h / 2) * nextK
        }, 360);
    }

    function zoomAt(factor, cx, cy) {
        userMovedCamera = true;
        const k = clamp(transform.k * factor, MIN_K, MAX_K);
        const real = k / transform.k;
        transform = {
            k,
            x: cx - (cx - transform.x) * real,
            y: cy - (cy - transform.y) * real
        };
        applyTransform();
    }

    function toWorld(clientX, clientY) {
        const rect = $('graph').getBoundingClientRect();
        return {
            x: (clientX - rect.left - transform.x) / transform.k,
            y: (clientY - rect.top - transform.y) / transform.k
        };
    }

    // ------------------------------------------------------------------
    // Highlighting & selection
    // ------------------------------------------------------------------

    function computeMatches() {
        matches = new Set();
        const terms = state.search.toLowerCase().split(/\s+/).filter(Boolean);
        if (terms.length === 0) { return; }

        const test = text => terms.every(term => text.includes(term));
        const groupHit = new Set();

        for (const node of state.model.nodes) {
            if (test(node.id.toLowerCase())) { groupHit.add(groupKeyOf(node)); }
        }

        for (const v of view.vertices) {
            if (v.kind === 'node') {
                if (test(v.node.id.toLowerCase())) { matches.add(v.id); }
            } else if (groupHit.has(v.group) || test(v.label.toLowerCase())) {
                matches.add(v.id);
            }
        }
    }

    function applyHighlight() {
        if (!dom) { return; }
        const focus = state.selected || state.hover;
        const depth = state.depth === 'transitive' ? Infinity : 1;
        const hasFocus = Boolean(focus) && view.vmap.has(focus);

        let uses = new Set();
        let usedBy = new Set();
        if (hasFocus) {
            uses = reach(view.out, focus, depth);
            usedBy = reach(view.inc, focus, depth);
        }

        const searching = state.search.trim().length > 0;

        for (const v of view.vertices) {
            const g = dom.nodes.get(v.id);
            const isSel = state.selected === v.id;
            g.classList.toggle('selected', isSel);
            g.classList.toggle('dep', hasFocus && uses.has(v.id));
            g.classList.toggle('dependent', hasFocus && usedBy.has(v.id));
            g.classList.toggle('match', searching && matches.has(v.id));

            let dim = false;
            if (hasFocus) { dim = focus !== v.id && !uses.has(v.id) && !usedBy.has(v.id); }
            else if (searching) { dim = !matches.has(v.id); }
            g.classList.toggle('dim', dim);
        }

        for (const link of view.links) {
            const entry = dom.edges.get(link.id);
            let cls = 'edge' + (link.inCycle ? ' cycle' : '');
            let dim = false;
            let marker = link.inCycle ? 'arrow-cycle' : 'arrow';

            if (hasFocus) {
                const outward = (link.s === focus || uses.has(link.s)) && uses.has(link.t);
                const inward = (link.t === focus || usedBy.has(link.t)) && usedBy.has(link.s);
                if (outward) { cls += ' out'; marker = 'arrow-out'; }
                else if (inward) { cls += ' in'; marker = 'arrow-in'; }
                else { dim = true; }
            } else if (searching) {
                dim = !(matches.has(link.s) && matches.has(link.t));
            }

            entry.path.setAttribute('class', cls + (dim ? ' dim' : ''));
            entry.path.setAttribute('marker-end', 'url(#' + marker + ')');
            if (entry.label) { entry.label.classList.toggle('dim', dim); }
        }

        const count = $('search-count');
        count.textContent = searching ? (matches.size === 0 ? 'no match' : matches.size + ' match' + (matches.size === 1 ? '' : 'es')) : '';
        scheduleMinimap();
    }

    function selectVertex(id, center) {
        state.selected = id;
        state.detailsOpen = true;
        if (state.isolate) { rebuild({ keepCamera: true }); }
        else { applyHighlight(); renderDetails(); }
        const v = view.vmap.get(id);
        if (v && center) { centerOn(v); }
    }

    function clearSelection() {
        if (!state.selected) { return; }
        state.selected = null;
        if (state.isolate) { state.isolate = false; rebuild({ keepCamera: true }); }
        else { applyHighlight(); renderDetails(); }
    }

    /** Make a file visible (un-hide / expand its group), then select it. */
    function focusNode(id) {
        const node = idx.byId.get(id);
        if (!node) { return; }
        const gid = groupKeyOf(node);
        let changed = false;
        if (state.hidden.delete(gid)) { changed = true; }
        if (state.collapsed.delete(gid)) { changed = true; }
        if (state.cyclesOnly && !node.inCycle) { state.cyclesOnly = false; changed = true; }

        state.selected = id;
        state.detailsOpen = true;
        if (changed || state.isolate) { rebuild({ keepCamera: true }); }
        else { applyHighlight(); renderDetails(); }

        const v = view.vmap.get(id);
        if (v) { centerOn(v); }
    }

    function openVertex(v) {
        if (v.kind === 'group') { toggleCollapse(v.group); return; }
        vscode.postMessage({ command: 'openFile', filePath: v.node.id });
    }

    function toggleCollapse(gid) {
        if (state.collapsed.has(gid)) { state.collapsed.delete(gid); } else { state.collapsed.add(gid); }
        if (state.selected && !view.vmap.has(state.selected)) { state.selected = null; }
        rebuild({ refit: true });
    }

    // ------------------------------------------------------------------
    // Side panels
    // ------------------------------------------------------------------

    function updateSubtitle() {
        const shown = view.vertices.reduce((sum, v) => sum + (v.kind === 'group' ? v.count : 1), 0);
        const total = state.model.nodes.length;
        $('subtitle').textContent = state.model.workspaceName + ' · ' +
            (shown === total ? plural(total, 'file') : shown + ' of ' + plural(total, 'file')) +
            ' · ' + plural(state.model.edges.length, 'dependency', 'dependencies');
    }

    function renderLegend() {
        const legend = $('legend');
        legend.replaceChildren();
        const groups = groupList();

        for (const group of groups) {
            const off = state.hidden.has(group.id);
            const collapsed = state.collapsed.has(group.id);
            const chip = el('span', {
                class: 'chip' + (off ? ' off' : ''), role: 'button', tabindex: 0,
                title: (off ? 'Show ' : 'Hide ') + group.name
            }, [
                el('span', { class: 'dot', style: 'background:' + group.color }),
                el('span', { text: truncate(group.name, 26) }),
                el('span', { class: 'n', text: String(group.nodeCount) }),
                el('button', {
                    class: 'mini', type: 'button',
                    title: collapsed ? 'Expand group' : 'Collapse group',
                    'aria-label': (collapsed ? 'Expand ' : 'Collapse ') + group.name,
                    text: collapsed ? '⊞' : '⊟'
                })
            ]);

            const mini = chip.querySelector('.mini');
            mini.addEventListener('click', event => { event.stopPropagation(); toggleCollapse(group.id); });
            const toggleHidden = () => {
                if (state.hidden.has(group.id)) { state.hidden.delete(group.id); } else { state.hidden.add(group.id); }
                rebuild({ refit: true });
            };
            chip.addEventListener('click', toggleHidden);
            chip.addEventListener('keydown', event => {
                if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); toggleHidden(); }
            });
            legend.appendChild(chip);
        }

        if (groups.length > 1) {
            legend.appendChild(el('span', { class: 'sep' }));
            const action = (text, handler) => el('button', { class: 'link', type: 'button', text, onclick: handler });
            legend.appendChild(action('Collapse all', () => {
                groups.forEach(g => state.collapsed.add(g.id));
                rebuild({ refit: true });
            }));
            legend.appendChild(action('Expand all', () => { state.collapsed.clear(); rebuild({ refit: true }); }));
            if (state.hidden.size > 0) {
                legend.appendChild(action('Show all', () => { state.hidden.clear(); rebuild({ refit: true }); }));
            }
        }
    }

    function renderInsights() {
        const box = $('insights');
        box.replaceChildren();
        const stats = state.model.stats;

        const stat = (value, label, extra, handler, pressed) => {
            const node = el(handler ? 'button' : 'div', {
                class: 'stat' + (extra ? ' ' + extra : ''), type: handler ? 'button' : undefined
            }, [el('b', { text: String(value) }), el('span', { text: label })]);
            if (handler) {
                node.addEventListener('click', handler);
                if (pressed !== undefined) { node.setAttribute('aria-pressed', String(pressed)); }
            }
            return node;
        };

        box.appendChild(stat(stats.nodes, 'files'));
        box.appendChild(stat(stats.edges, 'dependencies'));
        box.appendChild(stat(stats.projects, stats.projects === 1 ? 'project' : 'projects'));
        box.appendChild(stat(stats.longestChain, 'longest chain'));
        box.appendChild(stat(stats.entryPoints, 'entry points'));

        if (stats.cycles > 0) {
            const node = stat(stats.cycles, (stats.cycles === 1 ? 'circular group' : 'circular groups') +
                ' · ' + plural(stats.cyclicFiles, 'file'), 'bad', () => {
                state.cyclesOnly = !state.cyclesOnly;
                syncControls();
                rebuild({ refit: true });
            }, state.cyclesOnly);
            node.title = 'Click to show only files in circular dependencies';
            box.appendChild(node);
        } else {
            box.appendChild(stat('0', 'circular dependencies', 'good'));
        }

        for (const hub of stats.hubs.slice(0, 3)) {
            const node = stat(hub.dependents, 'use ' + truncate(hub.label, 22), '', () => focusNode(hub.id));
            node.title = 'Most depended-on: ' + hub.id;
            box.appendChild(node);
        }
    }

    function dotFor(node) {
        const group = groupById(groupKeyOf(node));
        return el('span', { class: 'dot', style: 'background:' + (group ? group.color : '#888') });
    }

    function fileList(ids, limit) {
        const list = el('div', { class: 'list' });
        const sorted = [...ids].sort((a, b) => a.localeCompare(b));
        for (const id of sorted.slice(0, limit)) {
            const node = idx.byId.get(id);
            const button = el('button', { type: 'button', title: id }, [
                dotFor(node),
                el('span', { class: 'name' }, [
                    el('span', { text: node.label }),
                    node.dir ? el('span', { class: 'dir', text: truncateStart(node.dir, 28) }) : null
                ])
            ]);
            button.addEventListener('click', () => focusNode(id));
            list.appendChild(button);
        }
        if (sorted.length > limit) {
            list.appendChild(el('div', { class: 'more', text: '+ ' + (sorted.length - limit) + ' more' }));
        }
        return list;
    }

    function renderDetails() {
        const panel = $('details');
        const selected = state.selected && view.vmap.get(state.selected);

        if (!selected || !state.detailsOpen) {
            panel.classList.remove('open');
            panel.replaceChildren();
            return;
        }

        panel.classList.add('open');
        panel.replaceChildren();
        const group = groupById(selected.group);

        const closeButton = el('button', { class: 'close', type: 'button', title: 'Close (Esc)', 'aria-label': 'Close details', text: '✕' });
        closeButton.addEventListener('click', () => { state.detailsOpen = false; clearSelection(); renderDetails(); });

        const badge = (text, color, danger) => el('span', { class: 'badge' + (danger ? ' danger' : '') }, [
            color ? el('span', { class: 'dot', style: 'background:' + color }) : null,
            el('span', { text })
        ]);

        const body = el('div', { class: 'body' });

        if (selected.kind === 'node') {
            const node = selected.node;
            const dependents = reach(idx.inc, node.id, Infinity);
            const dependencies = reach(idx.out, node.id, Infinity);

            panel.appendChild(el('header', null, [
                el('div', { class: 'heading' }, [
                    el('h2', { text: node.label }),
                    el('div', { class: 'path', text: node.id })
                ]),
                closeButton
            ]));

            body.appendChild(el('div', { class: 'badges' }, [
                group ? badge(group.name, group.color) : null,
                node.ext ? badge('.' + node.ext) : null,
                node.inCycle ? badge('circular dependency', null, true) : null
            ]));

            const actions = el('div', { class: 'actions' });
            const add = (text, handler, cls, pressed) => {
                const b = el('button', { class: 'btn ' + (cls || ''), type: 'button', text });
                if (pressed !== undefined) { b.setAttribute('aria-pressed', String(pressed)); }
                b.addEventListener('click', handler);
                actions.appendChild(b);
            };
            add('Open file', () => openVertex(selected), 'primary');
            add('Reveal', () => vscode.postMessage({ command: 'reveal', filePath: node.id }));
            add('Copy path', () => vscode.postMessage({ command: 'copyPath', filePath: node.id }));
            add('Isolate', () => { state.isolate = !state.isolate; syncControls(); rebuild({ refit: true }); }, '', state.isolate);
            body.appendChild(actions);

            body.appendChild(el('div', { class: 'metrics' }, [
                el('div', { class: 'metric' }, [el('b', { text: String(node.outDegree) }), el('span', { text: 'imports' })]),
                el('div', { class: 'metric' }, [el('b', { text: String(node.inDegree) }), el('span', { text: 'imported by' })]),
                el('div', { class: 'metric', title: 'Files that would be affected, directly or indirectly, if this file changes' }, [
                    el('b', { text: String(dependents.size) }), el('span', { text: 'blast radius' })])
            ]));

            const depthSeg = el('div', { class: 'seg', role: 'group', 'aria-label': 'Highlight depth' });
            for (const [value, label] of [['direct', 'Direct'], ['transitive', 'Transitive']]) {
                const b = el('button', { type: 'button', text: label });
                b.setAttribute('aria-pressed', String(state.depth === value));
                b.addEventListener('click', () => { state.depth = value; persist(); if (state.isolate) { rebuild({ refit: true }); } else { applyHighlight(); renderDetails(); } });
                depthSeg.appendChild(b);
            }
            body.appendChild(el('div', { class: 'section-title' }, [el('span', { text: 'Highlight depth' }), depthSeg]));

            body.appendChild(el('div', { class: 'section-title' }, [
                el('span', { text: 'Imports (' + idx.out.get(node.id).length + ')' })]));
            body.appendChild(idx.out.get(node.id).length ? fileList(idx.out.get(node.id), 40) : el('div', { class: 'more', text: 'Nothing — a leaf file.' }));

            body.appendChild(el('div', { class: 'section-title' }, [
                el('span', { text: 'Imported by (' + idx.inc.get(node.id).length + ')' })]));
            body.appendChild(idx.inc.get(node.id).length ? fileList(idx.inc.get(node.id), 40) : el('div', { class: 'more', text: 'Nobody — an entry point or unused file.' }));

            if (dependencies.size > 0 || dependents.size > 0) {
                body.appendChild(el('div', { class: 'section-title' }, [
                    el('span', { text: 'Reach' })]));
                body.appendChild(el('div', { class: 'more', text:
                    'Depends on ' + plural(dependencies.size, 'file') + ' transitively; ' +
                    plural(dependents.size, 'file') + ' depend on it.' }));
            }
        } else {
            panel.appendChild(el('header', null, [
                el('div', { class: 'heading' }, [
                    el('h2', { text: selected.label }),
                    el('div', { class: 'path', text: (group ? group.root : '') + ' · collapsed group' })
                ]),
                closeButton
            ]));

            const members = state.model.nodes.filter(n => groupKeyOf(n) === selected.group);
            body.appendChild(el('div', { class: 'badges' }, [group ? badge(group.name, group.color) : null,
                group && group.ecosystem !== 'unknown' ? badge(group.ecosystem) : null]));

            const actions = el('div', { class: 'actions' });
            const expand = el('button', { class: 'btn primary', type: 'button', text: 'Expand group' });
            expand.addEventListener('click', () => toggleCollapse(selected.group));
            const hide = el('button', { class: 'btn', type: 'button', text: 'Hide group' });
            hide.addEventListener('click', () => { state.hidden.add(selected.group); state.selected = null; rebuild({ refit: true }); });
            actions.appendChild(expand); actions.appendChild(hide);
            body.appendChild(actions);

            body.appendChild(el('div', { class: 'metrics' }, [
                el('div', { class: 'metric' }, [el('b', { text: String(selected.count) }), el('span', { text: 'files' })]),
                el('div', { class: 'metric' }, [el('b', { text: String(view.out.get(selected.id).length) }), el('span', { text: 'groups used' })]),
                el('div', { class: 'metric' }, [el('b', { text: String(view.inc.get(selected.id).length) }), el('span', { text: 'used by' })])
            ]));

            body.appendChild(el('div', { class: 'section-title' }, [el('span', { text: 'Most depended-on files' })]));
            const top = members.filter(n => n.inDegree > 0)
                .sort((a, b) => b.inDegree - a.inDegree).slice(0, 10).map(n => n.id);
            body.appendChild(top.length ? fileList(top, 10) : el('div', { class: 'more', text: 'No file in this group is imported by another.' }));
        }

        panel.appendChild(body);
    }

    // ------------------------------------------------------------------
    // Minimap
    // ------------------------------------------------------------------

    let minimapQueued = false;

    function scheduleMinimap() {
        if (minimapQueued) { return; }
        minimapQueued = true;
        requestAnimationFrame(() => { minimapQueued = false; drawMinimap(); });
    }

    let minimapMap = null;

    function drawMinimap() {
        const canvas = $('minimap');
        const ratio = window.devicePixelRatio || 1;
        const w = canvas.clientWidth;
        const h = canvas.clientHeight;
        if (canvas.width !== w * ratio) { canvas.width = w * ratio; canvas.height = h * ratio; }

        const ctx = canvas.getContext('2d');
        ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
        ctx.clearRect(0, 0, w, h);

        const bounds = view && contentBounds();
        if (!bounds) { minimapMap = null; return; }

        const pad = 8;
        const scale = Math.min((w - pad * 2) / bounds.w, (h - pad * 2) / bounds.h);
        const ox = (w - bounds.w * scale) / 2 - bounds.x * scale;
        const oy = (h - bounds.h * scale) / 2 - bounds.y * scale;
        minimapMap = { scale, ox, oy };

        const style = getComputedStyle(document.body);
        const fg = style.getPropertyValue('--vscode-foreground').trim() || '#ccc';

        ctx.globalAlpha = 0.18;
        ctx.fillStyle = fg;
        if (dom) {
            for (const lane of dom.lanes.values()) {
                if (lane.bbox) { ctx.fillRect(lane.bbox.x * scale + ox, lane.bbox.y * scale + oy, lane.bbox.w * scale, lane.bbox.h * scale); }
            }
        }

        ctx.globalAlpha = 0.95;
        const focus = state.selected;
        for (const v of view.vertices) {
            ctx.fillStyle = focus === v.id ? '#ffffff' : v.color;
            ctx.fillRect(v.x * scale + ox, v.y * scale + oy, Math.max(2, v.w * scale), Math.max(2, v.h * scale));
        }

        const stage = stageSize();
        const vx = (-transform.x / transform.k) * scale + ox;
        const vy = (-transform.y / transform.k) * scale + oy;
        const vw = (stage.w / transform.k) * scale;
        const vh = (stage.h / transform.k) * scale;
        ctx.globalAlpha = 1;
        ctx.strokeStyle = style.getPropertyValue('--vscode-focusBorder').trim() || '#3794ff';
        ctx.lineWidth = 1.5;
        ctx.strokeRect(vx, vy, vw, vh);
    }

    function minimapPan(event) {
        if (!minimapMap) { return; }
        const rect = $('minimap').getBoundingClientRect();
        const wx = (event.clientX - rect.left - minimapMap.ox) / minimapMap.scale;
        const wy = (event.clientY - rect.top - minimapMap.oy) / minimapMap.scale;
        const stage = stageSize();
        userMovedCamera = true;
        transform.x = stage.w / 2 - wx * transform.k;
        transform.y = stage.h / 2 - wy * transform.k;
        applyTransform();
    }

    // ------------------------------------------------------------------
    // Rebuild pipeline
    // ------------------------------------------------------------------

    function rebuild(options) {
        const opts = options || {};
        stopSim();
        buildView();

        if (state.selected && !view.vmap.has(state.selected)) { state.selected = null; }

        if (state.layout === 'force' && view.vertices.length > FORCE_LIMIT) {
            showHint('Force layout supports up to ' + FORCE_LIMIT + ' items. Collapse some groups first.');
            state.layout = 'layered';
            syncControls();
        }

        // The layered layout doubles as the seed for the force simulation.
        layeredLayout();

        computeMatches();
        render();

        if (state.layout === 'force') {
            startForce(Boolean(opts.refit));
        }

        if (opts.refit && state.layout !== 'force') { userMovedCamera = false; fit(true); }
        if (opts.refit && state.layout === 'force') { userMovedCamera = false; fit(false); }
        persist();
    }

    function syncControls() {
        for (const button of document.querySelectorAll('#group-by button')) {
            button.setAttribute('aria-pressed', String(button.dataset.value === state.groupBy));
        }
        for (const button of document.querySelectorAll('#layout button')) {
            button.setAttribute('aria-pressed', String(button.dataset.value === state.layout));
        }
        const direction = $('direction');
        direction.textContent = state.direction === 'LR' ? '→ Left to right' : '↓ Top to bottom';
        direction.style.display = state.layout === 'layered' ? '' : 'none';
        $('btn-cycles').setAttribute('aria-pressed', String(state.cyclesOnly));
        $('btn-labels').setAttribute('aria-pressed', String(state.showPath));
        $('btn-cycles').style.display = state.model && state.model.stats.cycles > 0 ? '' : 'none';
    }

    function showHint(text) {
        const hint = $('hint');
        hint.textContent = text;
        hint.style.opacity = '1';
        clearTimeout(hintTimer);
        hintTimer = setTimeout(() => {
            hint.style.opacity = '0';
        }, 4200);
    }

    function loadModel(model) {
        const firstLoad = state.model === null;
        state.model = model;
        idx = indexModel(model);

        if (firstLoad || !state.groupBy) {
            const multi = model.groups.project.length >= 2;
            if (!state.groupBy) {
                state.groupBy = multi || model.nodes.length <= 120 ? 'project' : 'folder';
            }
        }

        // Drop state that referred to groups that no longer exist.
        const known = new Set(groupList().map(g => g.id));
        for (const set of [state.hidden, state.collapsed]) {
            for (const id of [...set]) { if (!known.has(id)) { set.delete(id); } }
        }
        if (state.selected && !idx.byId.has(state.selected)) { state.selected = null; }

        if (firstLoad) {
            // Overview first for large graphs: collapse everything, let the user drill in.
            const groups = groupList();
            if (model.nodes.length > 450 && groups.length > 1) {
                groups.forEach(g => state.collapsed.add(g.id));
            }
        }

        syncControls();
        $('empty').querySelector('p').textContent = model.nodes.length === 0
            ? 'No local imports were found. Atlas analyses JavaScript/TypeScript and Java files today.'
            : 'Nothing to show with the current filters.';
        rebuild({ refit: true });
    }

    // ------------------------------------------------------------------
    // Export
    // ------------------------------------------------------------------

    const EXPORT_STYLE_PROPS = [
        'fill', 'fill-opacity', 'stroke', 'stroke-width', 'stroke-dasharray', 'stroke-opacity', 'opacity',
        'font-family', 'font-size', 'font-weight', 'text-anchor', 'dominant-baseline'
    ];

    function serialiseSvg() {
        const bounds = contentBounds();
        if (!bounds) { return null; }
        const margin = 40;
        const width = Math.ceil(bounds.w + margin * 2);
        const height = Math.ceil(bounds.h + margin * 2);

        const clone = layers.svg.cloneNode(true);
        const originals = layers.svg.querySelectorAll('*');
        const copies = clone.querySelectorAll('*');

        originals.forEach((source, i) => {
            const target = copies[i];
            if (!target || !(target instanceof SVGElement)) { return; }
            if (source.tagName === 'title') { return; }
            const computed = getComputedStyle(source);
            const parts = [];
            for (const prop of EXPORT_STYLE_PROPS) { parts.push(prop + ':' + computed.getPropertyValue(prop)); }
            target.setAttribute('style', parts.join(';'));
            target.removeAttribute('class');
        });

        clone.querySelectorAll('title').forEach(node => node.remove());
        clone.querySelectorAll('.lane-toggle').forEach(node => node.remove());
        const viewport = clone.querySelector('#viewport');
        viewport.setAttribute('transform', 'translate(' + (margin - bounds.x) + ' ' + (margin - bounds.y) + ')');
        clone.setAttribute('xmlns', SVG_NS);
        clone.setAttribute('width', width);
        clone.setAttribute('height', height);
        clone.setAttribute('viewBox', '0 0 ' + width + ' ' + height);
        clone.removeAttribute('aria-label');

        const background = document.createElementNS(SVG_NS, 'rect');
        background.setAttribute('width', width);
        background.setAttribute('height', height);
        background.setAttribute('fill', getComputedStyle(document.body).getPropertyValue('--vscode-editor-background') || '#1e1e1e');
        clone.insertBefore(background, clone.firstChild);

        return { text: new XMLSerializer().serializeToString(clone), width, height };
    }

    function exportGraph(format) {
        if (!view || view.vertices.length === 0) { showHint('Nothing to export.'); return; }
        const svg = serialiseSvg();
        if (!svg) { return; }

        if (format === 'svg') {
            vscode.postMessage({ command: 'export', format: 'svg', data: svg.text });
            return;
        }

        const scale = Math.min(2, 8000 / Math.max(svg.width, svg.height));
        const image = new Image();
        image.onload = () => {
            const canvas = document.createElement('canvas');
            canvas.width = Math.max(1, Math.round(svg.width * scale));
            canvas.height = Math.max(1, Math.round(svg.height * scale));
            const ctx = canvas.getContext('2d');
            ctx.scale(scale, scale);
            ctx.drawImage(image, 0, 0);
            const url = canvas.toDataURL('image/png');
            vscode.postMessage({ command: 'export', format: 'png', data: url.slice(url.indexOf(',') + 1) });
        };
        image.onerror = () => showHint('PNG export failed — try SVG instead.');
        image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg.text);
    }

    // ------------------------------------------------------------------
    // Events
    // ------------------------------------------------------------------

    function bindEvents() {
        const host = $('graph');
        const stage = host.parentElement;

        $('zoom-in').addEventListener('click', () => zoomAt(1.25, stageSize().w / 2, stageSize().h / 2));
        $('zoom-out').addEventListener('click', () => zoomAt(1 / 1.25, stageSize().w / 2, stageSize().h / 2));
        $('zoom-fit').addEventListener('click', () => { userMovedCamera = false; fit(true); });

        host.addEventListener('wheel', event => {
            event.preventDefault();
            const rect = host.getBoundingClientRect();
            const factor = Math.exp(-event.deltaY * (event.ctrlKey ? 0.01 : 0.0016));
            zoomAt(factor, event.clientX - rect.left, event.clientY - rect.top);
        }, { passive: false });

        let gesture = null;
        let lastTap = { id: null, time: 0 };

        host.addEventListener('pointerdown', event => {
            if (event.button !== 0) { return; }
            if (event.target.closest('.lane-toggle')) { return; }
            cancelAnimationFrame(cameraAnimation);

            const nodeEl = event.target.closest('.node');
            if (nodeEl) {
                const v = view.vmap.get(nodeEl.getAttribute('data-id'));
                const world = toWorld(event.clientX, event.clientY);
                gesture = { type: 'node', v, id: v.id, startX: event.clientX, startY: event.clientY,
                    dx: world.x - v.x, dy: world.y - v.y, moved: false };
            } else {
                gesture = { type: 'pan', startX: event.clientX, startY: event.clientY,
                    tx: transform.x, ty: transform.y, moved: false };
                host.classList.add('panning');
            }
            host.setPointerCapture(event.pointerId);
        });

        host.addEventListener('pointermove', event => {
            if (!gesture) { return; }
            const travelled = Math.hypot(event.clientX - gesture.startX, event.clientY - gesture.startY);
            if (!gesture.moved && travelled < 4) { return; }
            gesture.moved = true;

            if (gesture.type === 'pan') {
                userMovedCamera = true;
                transform.x = gesture.tx + (event.clientX - gesture.startX);
                transform.y = gesture.ty + (event.clientY - gesture.startY);
                applyTransform();
                return;
            }

            const world = toWorld(event.clientX, event.clientY);
            gesture.v.x = world.x - gesture.dx;
            gesture.v.y = world.y - gesture.dy;

            if (sim) {
                const body = sim.byId.get(gesture.v.id);
                body.x = gesture.v.x + gesture.v.w / 2;
                body.y = gesture.v.y + gesture.v.h / 2;
                body.fixed = true;
                sim.alpha = Math.max(sim.alpha, 0.25);
            } else if (state.layout === 'force') {
                startForce(false);
                const body = sim && sim.byId.get(gesture.v.id);
                if (body) { body.fixed = true; body.x = gesture.v.x + gesture.v.w / 2; body.y = gesture.v.y + gesture.v.h / 2; }
            } else {
                const g = dom.nodes.get(gesture.v.id);
                g.setAttribute('transform', 'translate(' + gesture.v.x + ' ' + gesture.v.y + ')');
                for (const link of view.links) {
                    if (link.s === gesture.v.id || link.t === gesture.v.id) { updateEdge(link); }
                }
                updateLanes();
                scheduleMinimap();
            }
        });

        const finish = event => {
            if (!gesture) { return; }
            const done = gesture;
            gesture = null;
            host.classList.remove('panning');
            try { host.releasePointerCapture(event.pointerId); } catch (error) { /* already released */ }

            if (sim && done.type === 'node') {
                const body = sim.byId.get(done.v.id);
                if (body) { body.fixed = false; }
            }

            if (done.moved) { return; }

            if (done.type === 'pan') {
                if (event.type === 'pointerup') {
                    if (state.selected) { clearSelection(); }
                }
                return;
            }

            const now = performance.now();
            if (lastTap.id === done.id && now - lastTap.time < 380) {
                lastTap = { id: null, time: 0 };
                openVertex(done.v);
                return;
            }
            lastTap = { id: done.id, time: now };
            selectVertex(done.id, false);
        };

        host.addEventListener('pointerup', finish);
        host.addEventListener('pointercancel', finish);

        host.addEventListener('dblclick', event => {
            if (!event.target.closest('.node') && !event.target.closest('.lane')) {
                userMovedCamera = false;
                fit(true);
            }
        });

        // Search
        const search = $('search');
        search.addEventListener('input', () => {
            state.search = search.value;
            matchCursor = -1;
            computeMatches();
            applyHighlight();
        });
        search.addEventListener('keydown', event => {
            if (event.key === 'Enter') {
                event.preventDefault();
                const list = view.vertices.filter(v => matches.has(v.id))
                    .sort((a, b) => a.y - b.y || a.x - b.x);
                if (list.length === 0) { return; }
                matchCursor = (matchCursor + (event.shiftKey ? -1 : 1) + list.length) % list.length;
                centerOn(list[matchCursor]);
            } else if (event.key === 'Escape') {
                search.value = '';
                state.search = '';
                computeMatches();
                applyHighlight();
                search.blur();
            }
        });

        // Toolbar
        for (const button of document.querySelectorAll('#group-by button')) {
            button.addEventListener('click', () => {
                if (state.groupBy === button.dataset.value) { return; }
                state.groupBy = button.dataset.value;
                state.hidden.clear();
                state.collapsed.clear();
                state.selected = null;
                state.isolate = false;
                syncControls();
                rebuild({ refit: true });
            });
        }
        for (const button of document.querySelectorAll('#layout button')) {
            button.addEventListener('click', () => {
                if (state.layout === button.dataset.value) { return; }
                state.layout = button.dataset.value;
                syncControls();
                rebuild({ refit: true });
            });
        }
        $('direction').addEventListener('click', () => {
            state.direction = state.direction === 'LR' ? 'TB' : 'LR';
            syncControls();
            rebuild({ refit: true });
        });
        $('btn-cycles').addEventListener('click', () => {
            state.cyclesOnly = !state.cyclesOnly;
            syncControls();
            rebuild({ refit: true });
        });
        $('btn-labels').addEventListener('click', () => {
            state.showPath = !state.showPath;
            syncControls();
            rebuild({ keepCamera: true });
        });
        $('btn-svg').addEventListener('click', () => exportGraph('svg'));
        $('btn-png').addEventListener('click', () => exportGraph('png'));
        $('btn-refresh').addEventListener('click', () => {
            vscode.postMessage({ command: 'refresh' });
            showHint('Re-analysing workspace…');
        });

        // Minimap
        const minimap = $('minimap');
        let draggingMinimap = false;
        minimap.addEventListener('pointerdown', event => {
            draggingMinimap = true;
            minimap.setPointerCapture(event.pointerId);
            minimapPan(event);
        });
        minimap.addEventListener('pointermove', event => { if (draggingMinimap) { minimapPan(event); } });
        minimap.addEventListener('pointerup', () => { draggingMinimap = false; });

        // Keyboard
        window.addEventListener('keydown', event => {
            const typing = ['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement && document.activeElement.tagName);
            if (event.key === '/' && !typing) { event.preventDefault(); search.focus(); search.select(); return; }
            if (typing) { return; }
            if (event.metaKey || event.ctrlKey || event.altKey) { return; }

            switch (event.key) {
                case 'Escape': clearSelection(); break;
                case 'f': case 'F': userMovedCamera = false; fit(true); break;
                case '+': case '=': zoomAt(1.25, stageSize().w / 2, stageSize().h / 2); break;
                case '-': case '_': zoomAt(1 / 1.25, stageSize().w / 2, stageSize().h / 2); break;
                case 'l': case 'L':
                    state.layout = state.layout === 'layered' ? 'force' : 'layered';
                    syncControls(); rebuild({ refit: true }); break;
                case 'c': case 'C':
                    if (state.model.stats.cycles > 0) { state.cyclesOnly = !state.cyclesOnly; syncControls(); rebuild({ refit: true }); }
                    break;
                case 'o': case 'O':
                    if (state.selected) { openVertex(view.vmap.get(state.selected)); }
                    break;
                case 'ArrowLeft': case 'ArrowRight': case 'ArrowUp': case 'ArrowDown': {
                    if (!state.selected) {
                        const pan = 60;
                        userMovedCamera = true;
                        transform.x += event.key === 'ArrowLeft' ? pan : event.key === 'ArrowRight' ? -pan : 0;
                        transform.y += event.key === 'ArrowUp' ? pan : event.key === 'ArrowDown' ? -pan : 0;
                        applyTransform();
                        event.preventDefault();
                    }
                    break;
                }
                default: break;
            }
        });

        // Refit on resize until the user takes over the camera.
        let resizeTimer = 0;
        new ResizeObserver(() => {
            clearTimeout(resizeTimer);
            resizeTimer = setTimeout(() => {
                if (view && !userMovedCamera) { fit(false); }
                scheduleMinimap();
            }, 80);
        }).observe(stage);

        window.addEventListener('message', event => {
            const message = event.data;
            if (!message) { return; }
            if (message.type === 'model') { loadModel(message.model); }
            else if (message.type === 'toast') { showHint(String(message.text || '')); }
        });
    }

    bindEvents();
    syncControls();
    showHint('Scroll to zoom · drag to pan · click a file to trace its dependencies · double-click to open · / to search');
    vscode.postMessage({ command: 'ready' });

    // Exposed for automated UI tests only.
    window.__atlasGraph = {
        state, get view() { return view; }, rebuild, focusNode, fit,
        get transform() { return transform; }
    };
})();
