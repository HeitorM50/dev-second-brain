import { commitVault } from "../../vault/git.js";
import { appendLog } from "../../vault/log.js";
import { projetoDaSessao } from "../../vault/descoberta.js";
import { getProject } from "../../vault/projects.js";

export const description = "Registra uma entrada no log diário de um projeto (corpo via stdin).";

function printUsage(stream: NodeJS.WriteStream): void {
    stream.write("Uso: brain log [slug] --titulo <título>   (corpo lido do stdin)\n");
}

async function readStdin(): Promise<string> {
    const chunks: Buffer[] = [];
    for await (const chunk of process.stdin) {
        chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : (chunk as Buffer));
    }
    return Buffer.concat(chunks).toString("utf-8");
}

export async function run(args: string[]): Promise<number> {
    if (args.includes("--help") || args.includes("-h")) {
        printUsage(process.stdout);
        return 0;
    }

    let slug: string | undefined;
    let titulo: string | undefined;

    for (let i = 0; i < args.length; i++) {
        const arg = args[i];
        if (arg === undefined) {
            continue;
        }

        if (arg === "--titulo") {
            const next = args[i + 1];
            if (next === undefined || next.startsWith("--")) {
                process.stderr.write('Flag "--titulo" exige um valor.\n');
                printUsage(process.stderr);
                return 2;
            }
            titulo = next;
            i++;
        } else if (arg.startsWith("--titulo=")) {
            titulo = arg.slice("--titulo=".length);
        } else if (arg.startsWith("-")) {
            process.stderr.write(`Flag desconhecida: "${arg}".\n`);
            printUsage(process.stderr);
            return 2;
        } else if (slug === undefined) {
            slug = arg;
        } else {
            process.stderr.write(`Argumento inesperado: "${arg}".\n`);
            printUsage(process.stderr);
            return 2;
        }
    }

    if (titulo === undefined || titulo.trim().length === 0) {
        process.stderr.write('Informe "--titulo <título>".\n');
        printUsage(process.stderr);
        return 2;
    }

    // Escrever no log é sinal de trabalho real: repo desconhecido vira projeto aqui
    // (é o caminho do Codex e de outras CLIs, que não têm o hook do Claude Code).
    const targetSlug = slug ?? projetoDaSessao(process.cwd())?.slug;
    if (targetSlug === undefined) {
        process.stderr.write(
            "Nenhum projeto encontrado para a pasta atual; informe o slug explicitamente.\n",
        );
        return 1;
    }

    const project = getProject(targetSlug);
    if (project === null) {
        process.stderr.write(`Projeto "${targetSlug}" não encontrado.\n`);
        return 1;
    }

    const corpo = await readStdin();
    const logPath = appendLog(project.slug, { titulo: titulo.trim(), corpo });
    commitVault(`log(${project.slug}): ${titulo.trim()}`);
    process.stdout.write(`${logPath}\n`);
    return 0;
}
