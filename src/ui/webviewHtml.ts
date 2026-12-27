import { randomBytes } from 'node:crypto';

/**
 * Shared helpers for Codebase Atlas webviews. Kept free of "vscode" imports
 * so the generated HTML can be rendered in a plain browser for testing.
 */

export function createNonce(): string {
    return randomBytes(16).toString('base64');
}

export function escapeHtml(value: string): string {
    return value.replace(/[&<>"']/g, character => ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;'
    }[character] as string));
}

export interface WebviewShellOptions {
    title: string;
    cspSource: string;
    nonce: string;
    styleUri: string;
    scriptUri: string;
    body: string;
}

/**
 * Wraps a body in a strict-CSP document that loads one stylesheet and one
 * script from the extension's media folder. Inline styles stay allowed
 * because the UI sets per-item colours through the CSSOM and style attributes.
 */
export function renderWebviewHtml(options: WebviewShellOptions): string {
    const { title, cspSource, nonce, styleUri, scriptUri, body } = options;

    return `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}'; img-src data: ${cspSource}; font-src ${cspSource};">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>${escapeHtml(title)}</title>
    <link rel="stylesheet" href="${styleUri}">
</head>
<body>
${body}
    <script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
}
