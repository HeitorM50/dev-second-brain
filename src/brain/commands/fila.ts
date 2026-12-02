import { enfileirarEmail, listarFila } from "../../vault/fila.js";

export const description = "Gerencia a fila local de e-mails (.brain/fila-email).";

function printUsage(stream: NodeJS.WriteStream): void {
    stream.write(
        [
            "Uso:",
            '  brain fila add --assunto "<texto>" [--projeto <slug>]   (corpo lido do stdin)',
            "  brain fila [list] [--json]",
            "",
        ].join("\n"),
    );
}

async function readStdin(): Promise<string> {
    const chunks: Buffer[] = [];
    for await (const chunk of process.stdin) {
        chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : (chunk as Buffer));
    }
    return Buffer.concat(chunks).toString("utf-8");
}

async function runAdd(args: string[]): Promise<number> {
    if (args.includes("--help") || args.includes("-h")) {
        printUsage(process.stdout);
        return 0;
    }

    let assunto: string | undefined;
    let projeto: string | undefined;

    for (let i = 0; i < args.length; i++) {
        const arg = args[i];
        if (arg === undefined) {
            continue;
        }
        if (arg === "--assunto") {
            const next = args[i + 1];
            if (next === undefined || next.startsWith("--")) {
                process.stderr.write('Flag "--assunto" exige um valor.\n');
                printUsage(process.stderr);
                return 2;
            }
            assunto = next;
            i++;
        } else if (arg.startsWith("--assunto=")) {
            assunto = arg.slice("--assunto=".length);
        } else if (arg === "--projeto") {
            const next = args[i + 1];
            if (next === undefined || next.startsWith("--")) {
                process.stderr.write('Flag "--projeto" exige um valor.\n');
                printUsage(process.stderr);
                return 2;
            }
            projeto = next;
            i++;
        } else if (arg.startsWith("--projeto=")) {
            projeto = arg.slice("--projeto=".length);
        } else {
            process.stderr.write(`Argumento desconhecido: "${arg}".\n`);
            printUsage(process.stderr);
            return 2;
        }
    }

    if (assunto === undefined || assunto.trim().length === 0) {
        process.stderr.write('Informe "--assunto <texto>".\n');
        printUsage(process.stderr);
        return 2;
    }

    const corpo = await readStdin();
    const item = enfileirarEmail({ assunto, corpo, projeto });
    process.stdout.write(`${item.id}\n`);
    return 0;
}

function runList(args: string[]): number {
    if (args.includes("--help") || args.includes("-h")) {
        printUsage(process.stdout);
        return 0;
    }

    let asJson = false;
    for (const arg of args) {
        if (arg === "--json") {
            asJson = true;
        } else {
            process.stderr.write(`Argumento desconhecido: "${arg}".\n`);
            printUsage(process.stderr);
            return 2;
        }
    }

    const itens = listarFila();
    if (asJson) {
        process.stdout.write(`${JSON.stringify(itens, null, 2)}\n`);
        return 0;
    }

    if (itens.length === 0) {
        process.stdout.write("Fila de e-mails vazia.\n");
        return 0;
    }

    for (const item of itens) {
        const tag = item.projeto !== undefined ? `[${item.projeto}] ` : "";
        process.stdout.write(`- ${item.id}  ${tag}${item.assunto}\n`);
    }
    return 0;
}

export async function run(args: string[]): Promise<number> {
    if (args.includes("--help") || args.includes("-h")) {
        printUsage(process.stdout);
        return 0;
    }

    const [sub, ...rest] = args;
    if (sub === undefined || sub === "--json") {
        return runList(args);
    }
    if (sub === "list") {
        return runList(rest);
    }
    if (sub === "add") {
        return runAdd(rest);
    }

    process.stderr.write(`Subcomando desconhecido: "${sub}".\n`);
    printUsage(process.stderr);
    return 2;
}
