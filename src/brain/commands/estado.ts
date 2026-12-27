import { avisoConferencia } from "../../vault/conferir.js";
import { readEstado, writeEstado } from "../../vault/estado.js";
import { commitVault } from "../../vault/git.js";
import { projetoDaSessao } from "../../vault/descoberta.js";
import { contextoEstado, gravarEstadoDoLog, projetosComEstadoAtrasado } from "../../vault/estado-log.js";
import { indiceNotas } from "../../vault/indice-notas.js";
import { getProject, projectForPath, type Project } from "../../vault/projects.js";

const MAX_INDICE = 6_000;

export const description = "Exibe ou atualiza (via --set e stdin) o estado.md de um projeto.";

function printUsage(stream: NodeJS.WriteStream): void {
    stream.write(
        [
            "Uso:",
            "  brain estado [slug] [--com-notas]   (--com-notas acrescenta os títulos das decisões e o que não bate com o repositório)",
            "  brain estado <slug> --set   (lê o novo estado do stdin)",
            "Job diário (log de workers → estado):",
            "  brain estado precisa          (slugs com log mais novo que o estado; exit 1 se nenhum)",
            "  brain estado contexto <slug>  (estado atual e log novo, para o modelo)",
            "  brain estado gravar <slug>    (lê do stdin, confere as seções e grava)",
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

/**
 * Os títulos e o aviso da conferência só saem a pedido: quem lê o estado para regravar com --set
 * não pode levá-los junto.
 */
function imprimir(project: Project, comNotas: boolean): void {
    process.stdout.write(readEstado(project.slug) ?? "");
    if (!comNotas) {
        return;
    }
    const extras = [avisoConferencia(project), indiceNotas(project.slug, MAX_INDICE)].filter((e) => e !== null);
    if (extras.length > 0) {
        process.stdout.write(`\n---\n(Daqui para baixo não faz parte do estado.md.)\n\n${extras.join("\n\n")}\n`);
    }
}

export async function run(args: string[]): Promise<number> {
    if (args.includes("--help") || args.includes("-h")) {
        printUsage(process.stdout);
        return 0;
    }

    // Com um segundo argumento (ou `precisa` sozinho) é o job; senão, a palavra é um slug.
    const [sub, alvo] = args;
    if (sub === "precisa" && args.length === 1) {
        const slugs = projetosComEstadoAtrasado();
        process.stdout.write(slugs.map((s) => `${s}\n`).join(""));
        return slugs.length > 0 ? 0 : 1;
    }
    if ((sub === "contexto" || sub === "gravar") && alvo !== undefined && !alvo.startsWith("-")) {
        try {
            if (sub === "contexto") {
                process.stdout.write(`${contextoEstado(alvo)}\n`);
            } else if (!gravarEstadoDoLog(alvo, await readStdin())) {
                process.stdout.write(`${alvo}: uma sessão atualizou o estado antes; mantive a versão dela.\n`);
            }
            return 0;
        } catch (error) {
            process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
            return 3;
        }
    }

    let slug: string | undefined;
    let setMode = false;
    let comNotas = false;

    for (const arg of args) {
        if (arg === "--set") {
            setMode = true;
        } else if (arg === "--com-notas") {
            comNotas = true;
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
        imprimir(project, comNotas);
        return 0;
    }

    const project = getProject(slug);
    if (project === null) {
        process.stderr.write(`Projeto "${slug}" não encontrado.\n`);
        return 1;
    }

    imprimir(project, comNotas);
    return 0;
}
