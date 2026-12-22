import { commitVault } from "../../vault/git.js";
import { formatLocalIsoDate } from "../../vault/pendencias.js";
import { getProject, listProjects } from "../../vault/projects.js";
import { buildWikiContext, writeWiki } from "../../vault/wiki.js";

export const description = "Wiki de síntese por projeto: contexto para o LLM, validação e gravação.";

/** Abaixo disso não há o que sintetizar: o wiki só repetiria as notas. */
const MIN_NOTAS = 3;

/**
 * Teto por execução: o precheck do Orca tem timeout de 300 s e cada projeto leva
 * ~60 s no sonnet. O que passar do teto fica para a próxima rodada (é diária).
 */
const MAX_POR_EXECUCAO = 3;

function printUsage(stream: NodeJS.WriteStream): void {
    stream.write(
        [
            "Uso:",
            "  brain wiki precisa            (até 3 slugs com wiki desatualizado; exit 1 se nenhum)",
            "  brain wiki contexto <slug>    (JSON com as notas-fonte, no stdout)",
            "  brain wiki gravar <slug>      (lê do stdin o array JSON do LLM, valida e grava)",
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

/** Convenção dos `precisa` do repo: exit 0 = há trabalho; exit 1 = nada a fazer. */
function precisa(): number {
    let listados = 0;
    for (const project of listProjects()) {
        if (listados >= MAX_POR_EXECUCAO) {
            break;
        }
        if (project.status === "arquivado") {
            continue;
        }
        const ctx = buildWikiContext(project.slug);
        if (ctx.notas.length >= MIN_NOTAS && !ctx.emDia) {
            process.stdout.write(`${project.slug}\n`);
            listados += 1;
        }
    }
    return listados > 0 ? 0 : 1;
}

function contexto(slug: string): number {
    const context = buildWikiContext(slug);
    process.stdout.write(`${JSON.stringify(context, null, 2)}\n`);

    // Resumo humano no stderr: não polui o JSON que vai para o pipe.
    const chars = context.notas.reduce((total, nota) => total + nota.corpo.length, 0);
    process.stderr.write(
        `${context.notas.length} notas, ~${Math.round(chars / 1000)}k caracteres`
            + ` · ${context.emDia ? "em dia (nada mudou)" : "precisa compilar"}\n`,
    );
    return 0;
}

async function gravar(slug: string): Promise<number> {
    let input: unknown;
    try {
        input = JSON.parse(await readStdin());
    } catch {
        process.stderr.write("stdin não é JSON válido; nada foi gravado.\n");
        return 1;
    }

    const result = writeWiki(slug, input, formatLocalIsoDate(new Date()));

    for (const { tema, motivos } of result.rejeitadas) {
        process.stderr.write(`✗ rejeitada ${tema}: ${motivos.join("; ")}\n`);
    }
    if (result.gravadas.length === 0) {
        process.stderr.write("Nenhuma página válida; o wiki não foi tocado.\n");
        return 1;
    }

    process.stdout.write(`✓ gravadas: ${result.gravadas.join(", ")}\n`);
    if (result.removidas.length > 0) {
        process.stdout.write(`✓ removidas (tema sumiu): ${result.removidas.join(", ")}\n`);
    }
    if (!result.completa) {
        process.stdout.write("⚠ compilação parcial: hash mantido, a próxima execução tenta de novo.\n");
    }

    commitVault(`wiki(${slug}): ${result.gravadas.length} tema(s)${result.completa ? "" : " (parcial)"}`);
    return result.completa ? 0 : 1;
}

export async function run(args: string[]): Promise<number> {
    const [sub, slug, ...rest] = args;

    if (sub === undefined || sub === "--help" || sub === "-h") {
        printUsage(sub === undefined ? process.stderr : process.stdout);
        return sub === undefined ? 2 : 0;
    }

    if (sub === "precisa") {
        return slug === undefined ? precisa() : (printUsage(process.stderr), 2);
    }

    if (sub !== "contexto" && sub !== "gravar") {
        process.stderr.write(`Subcomando desconhecido: "${sub}".\n`);
        printUsage(process.stderr);
        return 2;
    }

    if (slug === undefined || rest.length > 0) {
        printUsage(process.stderr);
        return 2;
    }
    if (getProject(slug) === null) {
        process.stderr.write(`Projeto "${slug}" não encontrado.\n`);
        return 1;
    }

    return sub === "contexto" ? contexto(slug) : gravar(slug);
}
