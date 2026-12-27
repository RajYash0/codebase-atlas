import type { RuntimeCommand } from './runtimeTypes';

/**
 * Splits a command line into arguments without involving a shell.
 * Supports single quotes, double quotes and backslash escapes outside of
 * single quotes. Returns an empty array for blank input.
 */
export function splitCommandLine(input: string): string[] {
    const args: string[] = [];
    let current = '';
    let hasToken = false;
    let quote: '"' | "'" | undefined;

    for (let i = 0; i < input.length; i++) {
        const character = input[i];

        if (quote) {
            if (character === quote) {
                quote = undefined;
            } else if (
                character === '\\' &&
                quote === '"' &&
                (input[i + 1] === '"' || input[i + 1] === '\\')
            ) {
                current += input[++i];
            } else {
                current += character;
            }

            continue;
        }

        if (character === '"' || character === "'") {
            quote = character;
            hasToken = true;
        } else if (/\s/.test(character)) {
            if (hasToken) {
                args.push(current);
                current = '';
                hasToken = false;
            }
        } else {
            current += character;
            hasToken = true;
        }
    }

    if (quote) {
        throw new Error('The command has an unterminated quote.');
    }

    if (hasToken) {
        args.push(current);
    }

    return args;
}

const WINDOWS_SHIMS = new Set([
    'npm', 'npx', 'yarn', 'pnpm', 'mvn', 'gradle', 'composer'
]);

/**
 * On Windows, many developer tools are .cmd shims that Node cannot spawn by
 * bare name. Returns the executable name to use on the given platform.
 */
export function platformExecutable(
    name: string,
    platform: NodeJS.Platform = process.platform
): string {
    return platform === 'win32' && WINDOWS_SHIMS.has(name.toLowerCase())
        ? `${name}.cmd`
        : name;
}

/** Quotes an argument for display so it can be pasted into a terminal. */
function quoteForDisplay(argument: string): string {
    return /^[\w@%+=:,./\\-]+$/.test(argument)
        ? argument
        : `"${argument.replace(/(["\\])/g, '\\$1')}"`;
}

/** Human-readable command line, for example `npm run dev`. */
export function formatCommandLine(command: RuntimeCommand): string {
    const executable = command.executable
        // Show the tool, not an absolute wrapper path or a Windows shim suffix.
        .replace(/^.*[\\/]/, '')
        .replace(/\.(cmd|bat|exe)$/i, '');

    return [executable, ...command.args].map(quoteForDisplay).join(' ');
}
