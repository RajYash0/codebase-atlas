import * as vscode from 'vscode';
import { analyzeProject } from './projectAnalyzer';
import { analyzeDependencies } from './dependencyAnalyzer';
import { createGraphPanel } from './graphPanel';

async function detectProjectTechnologies(): Promise<string[]> {
    const technologies: string[] = [];

    // Find Node.js package manifests.
    const packageFiles = await vscode.workspace.findFiles(
        '**/package.json',
        '**/{node_modules,.git,dist,build,out}/**'
    );

    for (const file of packageFiles) {
        try {
            const content = await vscode.workspace.fs.readFile(file);
            const packageJson = JSON.parse(
                Buffer.from(content).toString('utf8')
            );

            const dependencies = {
                ...packageJson.dependencies,
                ...packageJson.devDependencies
            };

            if (dependencies.react) {
                technologies.push('React');
            }

            if (dependencies.next) {
                technologies.push('Next.js');
            }

            if (dependencies.express) {
                technologies.push('Express');
            }

            if (dependencies.vite) {
                technologies.push('Vite');
            }
        } catch (error) {
            console.error(`Could not read ${file.fsPath}`, error);
        }
    }

    // Find Maven manifests.
    const pomFiles = await vscode.workspace.findFiles(
        '**/pom.xml',
        '**/{node_modules,.git,dist,build,out,target}/**'
    );

    for (const file of pomFiles) {
        try {
            const content = await vscode.workspace.fs.readFile(file);
            const pomContent = Buffer.from(content).toString('utf8');

            if (pomContent.includes('spring-boot')) {
                technologies.push('Spring Boot');
            }

            if (pomContent.includes('spring-boot-starter-web')) {
                technologies.push('Spring Web');
            }
        } catch (error) {
            console.error(`Could not read ${file.fsPath}`, error);
        }
    }

    return [...new Set(technologies)];
}

export function activate(context: vscode.ExtensionContext) {
    console.log('Codebase Atlas is now active!');

    // Register the workspace scanner command.
    const scanCommand = vscode.commands.registerCommand(
        'codebase-atlas.scanWorkspace',
        async () => {
            // Get the currently opened workspace.
            const workspaceFolders = vscode.workspace.workspaceFolders;
			const technologies = await detectProjectTechnologies();

            if (!workspaceFolders || workspaceFolders.length === 0) {
                vscode.window.showWarningMessage(
                    'Codebase Atlas: Please open a project folder first.'
                );
                return;
            }

            // Find files while excluding common generated directories.
            const files = await vscode.workspace.findFiles(
                '**/*',
                '**/{node_modules,.git,dist,build,out,.next,target}/**'
            );

            // Count files by extension.
const counts: Record<string, number> = {};

for (const file of files) {
    const fileName = file.path.split(/[\\/]/).pop() ?? '';

// Ignore extensionless files and standalone dotfiles.
if (!fileName.includes('.') || fileName.startsWith('.')) {
    continue;
}

const extension = fileName.split('.').pop()?.toLowerCase();

if (!extension) {
    continue;
}

counts[extension] = (counts[extension] ?? 0) + 1;
}

            // Create a readable summary.
            const summary = Object.entries(counts)
                .sort((a, b) => b[1] - a[1])
                .map(([extension, count]) => `${extension}: ${count}`)
                .join('\n');

            const workspaceName = workspaceFolders[0].name;

            const structure = await analyzeProject();

const formatSection = (
    title: string,
    files: string[]
): string[] => [
    title,
    '-'.repeat(title.length),
    ...(files.length > 0
        ? files.map(file => `  ${file}`)
        : ['  None detected']),
    ''
];

const message = [
    'CODEBASE ATLAS',
    '==============',
    '',
    `Workspace: ${workspaceName}`,
    `Files discovered: ${files.length}`,
    '',
    ...formatSection('FRONTEND', structure.frontend),
    ...formatSection('BACKEND', structure.backend),
    ...formatSection('CONFIGURATION & BUILD', structure.configuration),
    ...formatSection('TESTS', structure.tests),
    ...formatSection('DOCUMENTATION', structure.documentation),
    ...formatSection('OTHER FILES', structure.other),
    'DETECTED TECHNOLOGIES',
    '---------------------',
    ...(technologies.length > 0
        ? technologies.map(technology => `  ${technology}`)
        : ['  None detected'])
].join('\n');

            // Display the results.
            const document = await vscode.workspace.openTextDocument({
                content: message,
                language: 'plaintext'
            });

            await vscode.window.showTextDocument(document, {
                preview: true
            });

            vscode.window.showInformationMessage(
                `Codebase Atlas scanned ${files.length} files.`
            );
        }
    );

    context.subscriptions.push(scanCommand);

    // Keep the original Hello World command available.
    const helloCommand = vscode.commands.registerCommand(
        'codebase-atlas.helloWorld',
        () => {
            vscode.window.showInformationMessage(
                'Hello World from Codebase Atlas!'
            );
        }
    );

    context.subscriptions.push(helloCommand);

	const dependencyCommand = vscode.commands.registerCommand(
    'codebase-atlas.analyzeDependencies',
    async () => {
        const dependencies = await analyzeDependencies();

        const lines = [
            'CODEBASE ATLAS — DEPENDENCY ANALYSIS',
            '====================================',
            '',
            `Dependencies discovered: ${dependencies.length}`,
            ''
        ];

        for (const dependency of dependencies) {
            lines.push(
                `${dependency.source}`,
                `  └── ${dependency.target} (${dependency.type})`,
                ''
            );
        }

        if (dependencies.length === 0) {
            lines.push(
                'No local dependencies detected.',
                'Check that your workspace is open and contains supported source files.'
            );
        }

        const document = await vscode.workspace.openTextDocument({
            content: lines.join('\n'),
            language: 'plaintext'
        });

        await vscode.window.showTextDocument(document);

        vscode.window.showInformationMessage(
            `Codebase Atlas found ${dependencies.length} dependencies.`
        );
    }
);

context.subscriptions.push(dependencyCommand);
const graphCommand = vscode.commands.registerCommand(
    'codebase-atlas.showArchitectureGraph',
    async () => {
        try {
            const dependencies = await analyzeDependencies();

            createGraphPanel(
                context.extensionUri,
                dependencies
            );
        } catch (error) {
            console.error(
                '[Codebase Atlas] Graph generation failed:',
                error
            );

            vscode.window.showErrorMessage(
                'Codebase Atlas: Failed to generate the architecture graph.'
            );
        }
    }
);

context.subscriptions.push(graphCommand);
}

export function deactivate() {}
