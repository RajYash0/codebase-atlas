import * as vscode from 'vscode';
import * as path from 'path';
import { Dependency } from './dependencyAnalyzer';

export function createGraphPanel(
    extensionUri: vscode.Uri,
    dependencies: Dependency[]
): vscode.WebviewPanel {
    const panel = vscode.window.createWebviewPanel(
        'codebaseAtlasGraph',
        'Codebase Atlas: Architecture Graph',
        vscode.ViewColumn.One,
        {
            enableScripts: true,
            localResourceRoots: [extensionUri]
        }
    );

    panel.webview.html = getWebviewContent(dependencies);

    // Handle requests from the Webview to open source files.
    panel.webview.onDidReceiveMessage(async message => {
        if (
            message.command !== 'openFile' ||
            typeof message.filePath !== 'string'
        ) {
            return;
        }

        const workspace = vscode.workspace.workspaceFolders?.[0];

        if (!workspace) {
            vscode.window.showErrorMessage(
                'Codebase Atlas: No workspace is open.'
            );
            return;
        }

        const relativePath = message.filePath as string;

        // Reject absolute paths and traversal outside the workspace.
        if (
            path.posix.isAbsolute(relativePath) ||
            path.win32.isAbsolute(relativePath) ||
            relativePath.split(/[\\/]/).includes('..')
        ) {
            vscode.window.showErrorMessage(
                'Codebase Atlas: Invalid file path.'
            );
            return;
        }

        const fileUri = vscode.Uri.joinPath(
            workspace.uri,
            ...relativePath.split(/[\\/]/)
        );

        try {
            const document = await vscode.workspace.openTextDocument(fileUri);
            await vscode.window.showTextDocument(document);
        } catch {
            vscode.window.showErrorMessage(
                `Codebase Atlas: Could not open ${relativePath}.`
            );
        }
    });

    return panel;
}

function getWebviewContent(dependencies: Dependency[]): string {
    // Prevent a path containing '<' from accidentally ending the script tag.
    const serializedDependencies = JSON.stringify(dependencies).replace(
        /</g,
        '\\u003c'
    );

    return `
        <!DOCTYPE html>
        <html lang="en">
        <head>
            <meta charset="UTF-8">
            <meta
                name="viewport"
                content="width=device-width, initial-scale=1.0"
            >
            <title>Codebase Atlas</title>

            <style>
                body {
                    margin: 0;
                    padding: 24px;
                    font-family: var(--vscode-font-family);
                    color: var(--vscode-foreground);
                    background: var(--vscode-editor-background);
                }

                h1 {
                    margin-bottom: 8px;
                }

                .subtitle {
                    color: var(--vscode-descriptionForeground);
                    margin-bottom: 24px;
                }

                .legend {
                    display: flex;
                    gap: 20px;
                    margin: 16px 0;
                    font-size: 12px;
                }

                .legend span::before {
                    content: "";
                    display: inline-block;
                    width: 10px;
                    height: 10px;
                    margin-right: 6px;
                    border-radius: 50%;
                }

                .legend .frontend::before {
                    background: #38bdf8;
                }

                .legend .backend::before {
                    background: #a78bfa;
                }

                .toolbar {
                    display: flex;
                    align-items: center;
                    flex-wrap: wrap;
                    gap: 8px;
                    margin: 16px 0;
                }

                .toolbar button {
                    padding: 6px 12px;
                    color: var(--vscode-button-foreground);
                    background: var(--vscode-button-background);
                    border: none;
                    border-radius: 4px;
                    cursor: pointer;
                }

                .toolbar button:hover {
                    background: var(--vscode-button-hoverBackground);
                }

                .toolbar button:focus-visible {
                    outline: 2px solid var(--vscode-focusBorder);
                    outline-offset: 2px;
                }

                #zoom-level {
                    margin-left: 8px;
                    font-size: 12px;
                    color: var(--vscode-descriptionForeground);
                }

                #graph {
                    width: 100%;
                    height: min(72vh, 850px);
                    min-height: 420px;
                    border: 1px solid var(--vscode-panel-border);
                    border-radius: 8px;
                    overflow: hidden;
                    position: relative;
                    cursor: grab;
                    touch-action: none;
                }

                #graph.is-panning {
                    cursor: grabbing;
                }

                #graph svg {
                    display: block;
                    width: 100%;
                    height: 100%;
                    user-select: none;
                }

                .node {
                    cursor: pointer;
                    outline: none;
                }

                .node rect {
                    fill: var(--vscode-editorWidget-background);
                    stroke: var(--vscode-focusBorder);
                    stroke-width: 1.5;
                }

                .node.frontend rect {
                    stroke: #38bdf8;
                }

                .node.backend rect {
                    stroke: #a78bfa;
                }

                .node.other rect {
                    stroke: var(--vscode-charts-yellow);
                }

                .node text {
                    fill: var(--vscode-foreground);
                    font-size: 12px;
                    text-anchor: middle;
                    dominant-baseline: middle;
                    pointer-events: none;
                }

                .node:hover rect,
                .node:focus rect {
                    stroke-width: 3;
                }

                .edge {
                    stroke: var(--vscode-descriptionForeground);
                    stroke-width: 1.5;
                    fill: none;
                    opacity: 0.8;
                }

                .empty-state {
                    padding: 24px;
                    color: var(--vscode-descriptionForeground);
                }
            </style>
        </head>

        <body>
            <h1>Codebase Atlas</h1>

            <p class="subtitle">
                Architecture graph · ${dependencies.length} dependencies
            </p>

            <div class="legend">
                <span class="frontend">Frontend</span>
                <span class="backend">Backend</span>
            </div>

            <div class="toolbar">
                <button id="zoom-in" type="button" title="Zoom in">+</button>
                <button id="zoom-out" type="button" title="Zoom out">−</button>
                <button id="fit-graph" type="button" title="Fit graph to screen">
                    Fit to Screen
                </button>
                <span id="zoom-level">100%</span>
            </div>

            <div id="graph"></div>

            <script>
                const dependencies = ${serializedDependencies};
                const vscode = acquireVsCodeApi();
                const SVG_NS = 'http://www.w3.org/2000/svg';

                const NODE_WIDTH = 190;
                const NODE_HEIGHT = 48;
                const LAYER_GAP = 260;
                const NODE_GAP = 100;
                const GROUP_GAP = 100;
                const PADDING = 60;

                const MIN_SCALE = 0.2;
                const MAX_SCALE = 3;
                const ZOOM_FACTOR = 1.15;

                let currentScale = 1;
                let translateX = 0;
                let translateY = 0;
                let graphWidth = 800;
                let graphHeight = 600;

                let isDragging = false;
                let dragPointerId = null;
                let lastMouseX = 0;
                let lastMouseY = 0;
                let didDrag = false;

                function createSvgElement(tag, attributes = {}) {
                    const element = document.createElementNS(SVG_NS, tag);

                    for (const [key, value] of Object.entries(attributes)) {
                        element.setAttribute(key, String(value));
                    }

                    return element;
                }

                function getGroup(filePath) {
                    const normalizedPath = filePath.replace(/\\\\/g, '/');

                    if (normalizedPath.startsWith('frontend/')) {
                        return 'Frontend';
                    }

                    if (normalizedPath.startsWith('backend/')) {
                        return 'Backend';
                    }

                    return 'Other';
                }

                function updateViewport() {
                    const viewport = document.getElementById('graph-viewport');

                    if (!viewport) {
                        return;
                    }

                    viewport.setAttribute(
                        'transform',
                        'translate(' + translateX + ' ' + translateY +
                            ') scale(' + currentScale + ')'
                    );

                    document.getElementById('zoom-level').textContent =
                        Math.round(currentScale * 100) + '%';
                }

                function renderGraph() {
                    const container = document.getElementById('graph');

                    if (dependencies.length === 0) {
                        const message = document.createElement('p');
                        message.className = 'empty-state';
                        message.textContent =
                            'No dependencies found in this workspace.';
                        container.replaceChildren(message);
                        return;
                    }

                    // Create one node for every unique source or target file.
                    const nodePaths = new Set();

                    for (const dependency of dependencies) {
                        nodePaths.add(dependency.source);
                        nodePaths.add(dependency.target);
                    }

                    const nodes = [...nodePaths].map(filePath => ({
                        id: filePath,
                        label: filePath.split(/[\\/]/).pop() || filePath,
                        filePath,
                        layer: 0,
                        x: 0,
                        y: 0
                    }));

                    const nodeMap = new Map(
                        nodes.map(node => [node.id, node])
                    );

                    // Build incoming and outgoing adjacency lists.
                    const incoming = new Map();
                    const outgoing = new Map();

                    for (const node of nodes) {
                        incoming.set(node.id, []);
                        outgoing.set(node.id, []);
                    }

                    for (const dependency of dependencies) {
                        if (
                            !nodeMap.has(dependency.source) ||
                            !nodeMap.has(dependency.target)
                        ) {
                            continue;
                        }

                        outgoing.get(dependency.source).push(dependency.target);
                        incoming.get(dependency.target).push(dependency.source);
                    }

                    // Separate frontend, backend, and other project files.
                    const groups = ['Frontend', 'Backend', 'Other']
                        .map(name => ({
                            name,
                            nodes: nodes.filter(
                                node => getGroup(node.filePath) === name
                            )
                        }))
                        .filter(group => group.nodes.length > 0);

                    // Assign layers using topological traversal.
                    // Cyclic nodes are retained in a final layer.
                    for (const group of groups) {
                        const groupIds = new Set(
                            group.nodes.map(node => node.id)
                        );

                        const indegree = new Map();
                        const queue = [];

                        for (const node of group.nodes) {
                            const count = incoming.get(node.id).filter(
                                source => groupIds.has(source)
                            ).length;

                            indegree.set(node.id, count);

                            if (count === 0) {
                                queue.push(node.id);
                            }
                        }

                        const processed = new Set();

                        while (queue.length > 0) {
                            const currentId = queue.shift();

                            if (processed.has(currentId)) {
                                continue;
                            }

                            processed.add(currentId);

                            for (const targetId of outgoing.get(currentId)) {
                                if (!groupIds.has(targetId)) {
                                    continue;
                                }

                                const currentNode = nodeMap.get(currentId);
                                const targetNode = nodeMap.get(targetId);

                                targetNode.layer = Math.max(
                                    targetNode.layer,
                                    currentNode.layer + 1
                                );

                                const remaining = indegree.get(targetId) - 1;
                                indegree.set(targetId, remaining);

                                if (remaining === 0) {
                                    queue.push(targetId);
                                }
                            }
                        }

                        const finalLayer = Math.max(
                            0,
                            ...group.nodes.map(node => node.layer)
                        ) + 1;

                        for (const node of group.nodes) {
                            if (!processed.has(node.id)) {
                                node.layer = finalLayer;
                            }
                        }
                    }

                    // Position groups side by side and layers left to right.
                    let groupOffsetX = PADDING;
                    graphHeight = 600;

                    for (const group of groups) {
                        const layers = new Map();

                        for (const node of group.nodes) {
                            if (!layers.has(node.layer)) {
                                layers.set(node.layer, []);
                            }

                            layers.get(node.layer).push(node);
                        }

                        const maxLayer = Math.max(0, ...layers.keys());
                        let groupWidth = 0;

                        for (let layer = 0; layer <= maxLayer; layer++) {
                            const layerNodes = layers.get(layer) || [];

                            layerNodes.sort((a, b) =>
                                a.label.localeCompare(b.label)
                            );

                            const x = groupOffsetX + layer * LAYER_GAP;

                            groupWidth = Math.max(
                                groupWidth,
                                layer * LAYER_GAP + NODE_WIDTH
                            );

                            layerNodes.forEach((node, index) => {
                                node.x = x;
                                node.y = PADDING + 50 + index * NODE_GAP;
                            });

                            graphHeight = Math.max(
                                graphHeight,
                                PADDING * 2 + 50 +
                                    layerNodes.length * NODE_GAP
                            );
                        }

                        groupOffsetX += groupWidth + GROUP_GAP;
                    }

                    graphWidth = groupOffsetX + PADDING;

                    const svg = createSvgElement('svg', {
                        viewBox: '0 0 ' + graphWidth + ' ' + graphHeight,
                        role: 'img',
                        'aria-label': 'Source file dependency graph'
                    });

                    // Arrow definitions belong directly under the SVG.
                    const defs = createSvgElement('defs');
                    const marker = createSvgElement('marker', {
                        id: 'arrow',
                        markerWidth: 8,
                        markerHeight: 8,
                        refX: 7,
                        refY: 3,
                        orient: 'auto',
                        markerUnits: 'strokeWidth'
                    });

                    marker.appendChild(
                        createSvgElement('path', {
                            d: 'M0,0 L0,6 L8,3 z',
                            fill: 'var(--vscode-descriptionForeground)'
                        })
                    );

                    defs.appendChild(marker);
                    svg.appendChild(defs);

                    // Transform this group to zoom and pan the entire graph.
                    const viewport = createSvgElement('g', {
                        id: 'graph-viewport'
                    });
                    svg.appendChild(viewport);

                    // Draw group headings.
                    for (const group of groups) {
                        const minX = Math.min(
                            ...group.nodes.map(node => node.x)
                        );
                        const maxX = Math.max(
                            ...group.nodes.map(node => node.x)
                        );

                        const heading = createSvgElement('text', {
                            x: (minX + maxX + NODE_WIDTH) / 2,
                            y: PADDING,
                            'text-anchor': 'middle',
                            fill: 'var(--vscode-foreground)',
                            'font-size': 15,
                            'font-weight': 'bold'
                        });

                        heading.textContent = group.name;
                        viewport.appendChild(heading);
                    }

                    // Draw edges before nodes so the nodes appear on top.
                    for (const dependency of dependencies) {
                        const source = nodeMap.get(dependency.source);
                        const target = nodeMap.get(dependency.target);

                        if (!source || !target) {
                            continue;
                        }

                        const startX = source.x + NODE_WIDTH;
                        const startY = source.y + NODE_HEIGHT / 2;
                        const endX = target.x;
                        const endY = target.y + NODE_HEIGHT / 2;
                        const middleX = (startX + endX) / 2;

                        const edge = createSvgElement('path', {
                            d:
                                'M ' + startX + ' ' + startY +
                                ' C ' + middleX + ' ' + startY +
                                ', ' + middleX + ' ' + endY +
                                ', ' + endX + ' ' + endY,
                            class: 'edge',
                            'marker-end': 'url(#arrow)'
                        });

                        const title = createSvgElement('title');
                        title.textContent =
                            source.filePath + ' → ' + target.filePath;

                        edge.appendChild(title);
                        viewport.appendChild(edge);
                    }

                    // Draw nodes and keep click-to-open functionality.
                    for (const node of nodes) {
                        const nodeElement = createSvgElement('g', {
                            class: 'node ' + getGroup(node.filePath).toLowerCase(),
                            transform:
                                'translate(' + node.x + ' ' + node.y + ')',
                            tabindex: 0,
                            role: 'button',
                            'aria-label': 'Open ' + node.filePath
                        });

                        nodeElement.appendChild(
                            createSvgElement('rect', {
                                width: NODE_WIDTH,
                                height: NODE_HEIGHT,
                                rx: 8
                            })
                        );

                        const label = createSvgElement('text', {
                            x: NODE_WIDTH / 2,
                            y: NODE_HEIGHT / 2
                        });
                        label.textContent = node.label;
                        nodeElement.appendChild(label);

                        const title = createSvgElement('title');
                        title.textContent = node.filePath;
                        nodeElement.appendChild(title);

                        nodeElement.addEventListener('click', () => {
                            if (didDrag) {
                                didDrag = false;
                                return;
                            }

                            vscode.postMessage({
                                command: 'openFile',
                                filePath: node.filePath
                            });
                        });

                        nodeElement.addEventListener('keydown', event => {
                            if (event.key === 'Enter' || event.key === ' ') {
                                event.preventDefault();

                                vscode.postMessage({
                                    command: 'openFile',
                                    filePath: node.filePath
                                });
                            }
                        });

                        viewport.appendChild(nodeElement);
                    }

                    container.replaceChildren(svg);
                    updateViewport();
                }

                function zoomAtPoint(factor, pointX, pointY) {
                    const previousScale = currentScale;
                    const nextScale = Math.min(
                        MAX_SCALE,
                        Math.max(MIN_SCALE, currentScale * factor)
                    );

                    const actualFactor = nextScale / previousScale;

                    // Keep the selected point stationary during zoom.
                    translateX = pointX - (pointX - translateX) * actualFactor;
                    translateY = pointY - (pointY - translateY) * actualFactor;
                    currentScale = nextScale;

                    updateViewport();
                }

                function fitGraphToScreen() {
                    const container = document.getElementById('graph');

                    if (!graphWidth || !graphHeight) {
                        return;
                    }

                    const padding = 30;
                    const availableWidth = container.clientWidth - padding * 2;
                    const availableHeight = container.clientHeight - padding * 2;

                    if (availableWidth <= 0 || availableHeight <= 0) {
                        return;
                    }

                    currentScale = Math.min(
                        MAX_SCALE,
                        Math.max(
                            MIN_SCALE,
                            Math.min(
                                availableWidth / graphWidth,
                                availableHeight / graphHeight
                            )
                        )
                    );

                    translateX =
                        (container.clientWidth - graphWidth * currentScale) / 2;
                    translateY =
                        (container.clientHeight - graphHeight * currentScale) / 2;

                    updateViewport();
                }

                document.getElementById('zoom-in').addEventListener('click', () => {
                    const container = document.getElementById('graph');
                    zoomAtPoint(
                        ZOOM_FACTOR,
                        container.clientWidth / 2,
                        container.clientHeight / 2
                    );
                });

                document.getElementById('zoom-out').addEventListener('click', () => {
                    const container = document.getElementById('graph');
                    zoomAtPoint(
                        1 / ZOOM_FACTOR,
                        container.clientWidth / 2,
                        container.clientHeight / 2
                    );
                });

                document.getElementById('fit-graph').addEventListener(
                    'click',
                    fitGraphToScreen
                );

                const graphContainer = document.getElementById('graph');

                graphContainer.addEventListener('wheel', event => {
                    event.preventDefault();

                    const rect = graphContainer.getBoundingClientRect();
                    zoomAtPoint(
                        event.deltaY < 0 ? ZOOM_FACTOR : 1 / ZOOM_FACTOR,
                        event.clientX - rect.left,
                        event.clientY - rect.top
                    );
                }, { passive: false });

                graphContainer.addEventListener('pointerdown', event => {
                    if (event.button !== 0 || event.target.closest('.node')) {
                        return;
                    }

                    isDragging = true;
                    dragPointerId = event.pointerId;
                    didDrag = false;
                    lastMouseX = event.clientX;
                    lastMouseY = event.clientY;

                    graphContainer.classList.add('is-panning');
                    graphContainer.setPointerCapture(event.pointerId);
                });

                graphContainer.addEventListener('pointermove', event => {
                    if (!isDragging || event.pointerId !== dragPointerId) {
                        return;
                    }

                    const deltaX = event.clientX - lastMouseX;
                    const deltaY = event.clientY - lastMouseY;

                    if (Math.abs(deltaX) > 0 || Math.abs(deltaY) > 0) {
                        didDrag = true;
                    }

                    translateX += deltaX;
                    translateY += deltaY;
                    lastMouseX = event.clientX;
                    lastMouseY = event.clientY;

                    updateViewport();
                });

                function stopDragging(event) {
                    if (event.pointerId !== dragPointerId) {
                        return;
                    }

                    isDragging = false;
                    dragPointerId = null;
                    graphContainer.classList.remove('is-panning');

                    // Let any click event finish before clearing the drag flag.
                    setTimeout(() => {
                        didDrag = false;
                    }, 0);
                }

                graphContainer.addEventListener('pointerup', stopDragging);
                graphContainer.addEventListener('pointercancel', stopDragging);
                graphContainer.addEventListener('lostpointercapture', () => {
                    isDragging = false;
                    dragPointerId = null;
                    graphContainer.classList.remove('is-panning');
                });

                renderGraph();

                requestAnimationFrame(() => {
                    fitGraphToScreen();
                });

                window.addEventListener('resize', fitGraphToScreen);
            </script>
        </body>
        </html>
    `;
}
