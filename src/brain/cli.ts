import { existsSync, readdirSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";

const COMMAND_NAME = /^[a-z0-9-]+$/;
const COMMANDS_DIR = join(import.meta.dirname, "commands");

/** Algo quebrou. Diferente de 1, que nos comandos `precisa` quer dizer "nada a fazer". */
export const SAIDA_ERRO = 3;

export type CommandModule = {
    description: string;
    run: (args: string[]) => Promise<number>;
};

function discoverCommands(): string[] {
    if (!existsSync(COMMANDS_DIR)) {
        return [];
    }

    const names = new Set<string>();
    for (const entry of readdirSync(COMMANDS_DIR, { withFileTypes: true })) {
        if (!entry.isFile()) {
            continue;
        }
        if (entry.name.endsWith(".d.ts") || entry.name.endsWith(".test.ts")) {
            continue;
        }
        if (entry.name.endsWith(".ts") || entry.name.endsWith(".js")) {
            const name = entry.name.slice(0, -3);
            if (COMMAND_NAME.test(name)) {
                names.add(name);
            }
        }
    }

    return [...names].sort((a, b) => a.localeCompare(b));
}

function commandExists(name: string): boolean {
    if (!COMMAND_NAME.test(name)) {
        return false;
    }
    return (
        existsSync(join(COMMANDS_DIR, `${name}.ts`)) ||
        existsSync(join(COMMANDS_DIR, `${name}.js`))
    );
}

async function loadCommand(name: string): Promise<CommandModule> {
    const mod = (await import(`./commands/${name}.js`)) as Partial<CommandModule>;
    if (typeof mod.run !== "function" || typeof mod.description !== "string") {
        throw new Error(
            `Comando "${name}" inválido: deve exportar "description" e "run(args)".`,
        );
    }
    return { description: mod.description, run: mod.run };
}

async function printHelp(): Promise<number> {
    const names = discoverCommands();
    const entries: { name: string; description: string }[] = [];

    for (const name of names) {
        try {
            const mod = await loadCommand(name);
            entries.push({ name, description: mod.description });
        } catch {
            entries.push({ name, description: "(erro ao carregar comando)" });
        }
    }

    const maxWidth = entries.reduce((max, item) => Math.max(max, item.name.length), 0);
    const lines = ["Uso: brain <comando> [args]", "", "Comandos disponíveis:"];
    for (const entry of entries) {
        lines.push(`  ${entry.name.padEnd(maxWidth + 2)}${entry.description}`);
    }
    lines.push("");

    process.stdout.write(lines.join("\n"));
    return 0;
}

export async function runCli(argv: string[]): Promise<number> {
    const [cmd, ...rest] = argv;

    if (cmd === undefined || cmd === "--help" || cmd === "-h") {
        return printHelp();
    }

    if (!commandExists(cmd)) {
        process.stderr.write(
            `Comando desconhecido: "${cmd}". Use "brain --help" para ver os comandos disponíveis.\n`,
        );
        return 2;
    }

    try {
        const mod = await loadCommand(cmd);
        return await mod.run(rest);
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        process.stderr.write(`Erro: ${message}\n`);
        return SAIDA_ERRO;
    }
}

function isMainModule(): boolean {
    const entry = process.argv[1];
    if (entry === undefined) {
        return false;
    }
    try {
        return realpathSync(resolve(entry)) === realpathSync(import.meta.filename);
    } catch {
        return resolve(entry) === resolve(import.meta.filename);
    }
}

if (isMainModule()) {
    const code = await runCli(process.argv.slice(2));
    process.exitCode = code;
}
