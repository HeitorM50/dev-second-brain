import { readFileSync } from "node:fs";
import { recordHealth } from "../../health.js";
import {
    aplicarClassificacoes,
    listarPendentes,
    temNovidade,
    type AplicarItemInput,
} from "../../vault/caixa.js";
import { sincronizarInbox } from "../../vault/inbox.js";
import { listProjects } from "../../vault/projects.js";

export const description = "Gerencia a caixa de entrada do celular (novidades, pendentes e aplicação).";

function printUsage(stream: NodeJS.WriteStream): void {
    stream.write(
        [
            "Uso:",
            "  brain caixa sincronizar   (git pull do brain-inbox; sempre sai 0)",
            "  brain caixa tem-novidade",
            "  brain caixa pendentes [--json]",
            "  brain caixa aplicar < itens.json",
            "",
        ].join("\n"),
    );
}

function readStdin(): string {
    return readFileSync(0, "utf-8");
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseAplicarPayload(raw: string): AplicarItemInput[] {
    const trimmed = raw.trim();
    if (trimmed.length === 0) {
        throw new Error("Entrada JSON vazia no stdin.");
    }

    let parsed: unknown;
    try {
        parsed = JSON.parse(trimmed) as unknown;
    } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        throw new Error(`JSON inválido no stdin: ${msg}`);
    }

    if (!Array.isArray(parsed)) {
        throw new Error("Esperado um array JSON de itens classificados no stdin.");
    }

    const items: AplicarItemInput[] = [];
    for (let i = 0; i < parsed.length; i++) {
        const entry = parsed[i];
        if (!isPlainObject(entry)) {
            throw new Error(`Item #${i + 1} não é um objeto JSON.`);
        }

        const id = entry["id"];
        if (typeof id !== "string" || id.trim().length === 0) {
            throw new Error(`Item #${i + 1} sem campo obrigatório "id" (string não vazia).`);
        }

        const titulo = entry["titulo"];
        if (typeof titulo !== "string" || titulo.trim().length === 0) {
            throw new Error(`Item #${i + 1} ("${id}") sem campo obrigatório "titulo".`);
        }

        const rawProjeto = entry["projeto"];
        let projeto: string | null;
        if (rawProjeto === null || rawProjeto === undefined) {
            projeto = null;
        } else if (typeof rawProjeto === "string") {
            projeto = rawProjeto;
        } else {
            throw new Error(`Item #${i + 1} ("${id}"): "projeto" deve ser string ou null.`);
        }

        const rawData = entry["data"];
        let data: string | undefined;
        if (rawData === null || rawData === undefined || rawData === "") {
            data = undefined;
        } else if (typeof rawData === "string") {
            data = rawData;
        } else {
            throw new Error(`Item #${i + 1} ("${id}"): "data" deve ser string no formato AAAA-MM-DD.`);
        }

        const rawHora = entry["hora"];
        let hora: string | undefined;
        if (rawHora === null || rawHora === undefined || rawHora === "") {
            hora = undefined;
        } else if (typeof rawHora === "string") {
            hora = rawHora;
        } else {
            throw new Error(`Item #${i + 1} ("${id}"): "hora" deve ser string no formato HH:MM.`);
        }

        items.push({
            id: id.trim(),
            projeto,
            titulo: titulo.trim(),
            ...(data !== undefined ? { data } : {}),
            ...(hora !== undefined ? { hora } : {}),
        });
    }

    return items;
}

// Sempre devolve 0: sem rede, a caixa segue com o que já estava baixado (e com a
// caixa.md da Siri). A falha fica registrada na seção Saúde.
function runSincronizar(args: string[]): number {
    if (args.includes("--help") || args.includes("-h")) {
        printUsage(process.stdout);
        return 0;
    }
    const res = sincronizarInbox();
    if (res.status === "desligada") {
        process.stdout.write('brain-inbox desligado (sem "inbox" em .brain/config.json).\n');
    } else if (res.status === "ok") {
        process.stdout.write(`brain-inbox sincronizado: ${res.detalhe}.\n`);
    } else {
        process.stderr.write(`brain-inbox não sincronizou: ${res.detalhe}\n`);
    }
    return 0;
}

function runTemNovidade(args: string[]): number {
    if (args.includes("--help") || args.includes("-h")) {
        printUsage(process.stdout);
        return 0;
    }
    if (args.length > 0) {
        process.stderr.write(`Argumento inesperado: "${args[0]}".\n`);
        printUsage(process.stderr);
        return 2;
    }

    return temNovidade() ? 0 : 1;
}

function runPendentes(args: string[]): number {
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

    const pendentes = listarPendentes();
    const projetos = listProjects().map((p) => ({
        slug: p.slug,
        nome: p.nome,
        status: p.status,
    }));

    if (asJson) {
        process.stdout.write(`${JSON.stringify({ pendentes, projetos }, null, 2)}\n`);
        return 0;
    }

    if (pendentes.length === 0) {
        process.stdout.write("Nenhuma linha nova na caixa.\n");
        return 0;
    }

    for (const item of pendentes) {
        const quando = item.quando !== null ? `[${item.quando}] ` : "";
        process.stdout.write(`- ${item.id}  ${quando}${item.texto}\n`);
    }
    return 0;
}

function runAplicar(args: string[]): number {
    if (args.includes("--help") || args.includes("-h")) {
        printUsage(process.stdout);
        return 0;
    }
    if (args.length > 0) {
        process.stderr.write(`Argumento inesperado: "${args[0]}".\n`);
        printUsage(process.stderr);
        return 2;
    }

    let items: AplicarItemInput[];
    try {
        items = parseAplicarPayload(readStdin());
    } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        recordHealth("caixa", false, msg);
        process.stderr.write(`Erro: ${msg}\n`);
        return 1;
    }

    const resultado = aplicarClassificacoes(items);

    for (const aviso of resultado.avisos) {
        process.stderr.write(`Aviso: ${aviso}\n`);
    }
    for (const erro of resultado.erros) {
        process.stderr.write(`Erro: ${erro}\n`);
    }

    const novos = resultado.itens.filter(
        (i) => i.jaProcessado !== true && i.rejeitado !== true,
    ).length;
    const eventosCriados = resultado.itens.filter(
        (i) => i.eventId !== undefined && i.eventoJaExistia !== true,
    ).length;

    process.stdout.write(
        `Caixa aplicada: ${novos} ${novos === 1 ? "nova pendência" : "novas pendências"}, `
        + `${eventosCriados} ${eventosCriados === 1 ? "evento criado" : "eventos criados"}.\n`,
    );

    return resultado.erros.length > 0 ? 1 : 0;
}

export async function run(args: string[]): Promise<number> {
    const [sub, ...rest] = args;

    if (sub === undefined || sub === "--help" || sub === "-h") {
        printUsage(process.stdout);
        return 0;
    }

    if (sub === "sincronizar") {
        return runSincronizar(rest);
    }
    if (sub === "tem-novidade") {
        return runTemNovidade(rest);
    }
    if (sub === "pendentes") {
        return runPendentes(rest);
    }
    if (sub === "aplicar") {
        return runAplicar(rest);
    }

    process.stderr.write(`Subcomando desconhecido em "caixa": "${sub}".\n`);
    printUsage(process.stderr);
    return 2;
}
