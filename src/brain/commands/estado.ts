import { readEstado, writeEstado } from "../../vault/estado.js";
import { commitVault } from "../../vault/git.js";
import { projetoDaSessao } from "../../vault/descoberta.js";
import { getProject, projectForPath } from "../../vault/projects.js";

export const description = "Exibe ou atualiza (via --set e stdin) o estado.md de um projeto.";

function printUsage(stream: NodeJS.WriteStream): void {
    stream.write(
        [
            "Uso:",
            "  brain estado [slug]",
            "  brain estado <slug> --set   (lê o novo estado do stdin)",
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

export async function run(args: string[]): Promise<number> {
    if (args.includes("--help") || args.includes("-h")) {
        printUsage(process.stdout);
        return 0;
    }

    let slug: string | undefined;
    let setMode = false;

    for (const arg of args) {
        if (arg === "--set") {
            setMode = true;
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

    if (setMode) {
        // Gravar estado também cadastra o repo desconhecido (ver brain log).
        const targetSlug = slug ?? projetoDaSessao(process.cwd())?.slug;
        if (targetSlug === undefined) {
            process.stderr.write(
                "Informe o slug do projeto ou rode dentro de um repositório git.\n",
            );
            return 2;
        }

        const project = getProject(targetSlug);
        if (project === null) {
            process.stderr.write(`Projeto "${targetSlug}" não encontrado.\n`);
            return 1;
        }

        const content = await readStdin();
        writeEstado(project.slug, content);
        commitVault(`estado(${project.slug}): atualiza estado`);
        return 0;
    }

    if (slug === undefined) {
        const project = projectForPath(process.cwd());
        if (project === null) {
            return 0;
        }
        const content = readEstado(project.slug);
        if (content !== null) {
            process.stdout.write(content);
        }
        return 0;
    }

    const project = getProject(slug);
    if (project === null) {
        process.stderr.write(`Projeto "${slug}" não encontrado.\n`);
        return 1;
    }

    const content = readEstado(project.slug);
    if (content !== null) {
        process.stdout.write(content);
    }
    return 0;
}
