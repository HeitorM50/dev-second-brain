import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { basename, extname } from "node:path";

import { parseChatGpt } from "../../importar/chatgpt.js";
import { parseClaude } from "../../importar/claude.js";
import { ORIGENS, type Origem, type ResultadoParse } from "../../importar/conversa.js";
import { parseMemoria } from "../../importar/memoria.js";
import { importarConversas, lerCursor, listarPendentes } from "../../importar/raw.js";
import { aplicarTriagem, contextoTriagem } from "../../importar/triagem.js";
import { commitVault } from "../../vault/git.js";

export const description = "Importa conversas do ChatGPT/Claude (export oficial) e dumps de memória para triagem.";

/** Teto padrão de `pendentes`: cada conversa é uma chamada ao haiku. */
const MAX_PADRAO = 10;

function printUsage(stream: NodeJS.WriteStream): void {
    stream.write(
        [
            "Uso:",
            "  brain importar arquivo <export.zip|conversations.json|memoria.txt> [--origem chatgpt|claude|memoria]",
            "                                   (grava as conversas em raw/; não chama LLM)",
            "  brain importar status            (quantas conversas em cada estado)",
            "  brain importar pendentes [--max N]  (\"origem<TAB>id\" das que esperam triagem; exit 1 se nenhuma)",
            "  brain importar contexto <origem> <id>  (JSON para o LLM, no stdout)",
            "  brain importar aplicar <origem> <id>   (lê do stdin o array JSON do LLM, valida e propõe)",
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

function parseOrigem(value: string | undefined): Origem | null {
    return value !== undefined && (ORIGENS as readonly string[]).includes(value) ? (value as Origem) : null;
}

function flag(args: string[], name: string): string | undefined {
    const index = args.indexOf(name);
    return index >= 0 ? args[index + 1] : undefined;
}

/**
 * Lê o conversations.json de dentro do ZIP sem extrair nada para o disco:
 * `unzip -p` manda só aquele arquivo para o stdout. Um ZIP baixado é dado não
 * confiável; extrair tudo criaria arquivos (e caminhos) que ninguém conferiu.
 */
function lerJsonDoZip(zip: string): unknown {
    let texto: string;
    try {
        texto = execFileSync("unzip", ["-p", zip, "conversations.json"], {
            encoding: "utf-8",
            maxBuffer: 1024 * 1024 * 1024, // export grande passa de centenas de MB
        });
    } catch {
        throw new Error(`Não achei conversations.json dentro de ${zip}.`);
    }
    return JSON.parse(texto) as unknown;
}

/** Pelo formato: `mapping` é do ChatGPT, `chat_messages` é do Claude. */
function detectarOrigem(data: unknown): Origem | null {
    if (!Array.isArray(data)) return null;
    const primeiro: unknown = data.find((item) => typeof item === "object" && item !== null);
    if (primeiro === undefined) return null;
    if ("mapping" in (primeiro as object)) return "chatgpt";
    if ("chat_messages" in (primeiro as object)) return "claude";
    return null;
}

function lerArquivo(path: string, forcada: Origem | null): ResultadoParse {
    const ext = extname(path).toLowerCase();
    if (forcada === "memoria" || ext === ".txt" || ext === ".md") {
        return parseMemoria(readFileSync(path, "utf-8"), basename(path), new Date());
    }

    const data = ext === ".zip" ? lerJsonDoZip(path) : (JSON.parse(readFileSync(path, "utf-8")) as unknown);
    const origem = forcada ?? detectarOrigem(data);
    if (origem === "chatgpt") return parseChatGpt(data);
    if (origem === "claude") return parseClaude(data);
    throw new Error("Não reconheci o formato do export. Passe --origem chatgpt ou --origem claude.");
}

function arquivo(args: string[]): number {
    const path = args[0];
    if (path === undefined || path.startsWith("--")) {
        printUsage(process.stderr);
        return 2;
    }
    const origemFlag = flag(args, "--origem");
    const forcada = parseOrigem(origemFlag);
    if (origemFlag !== undefined && forcada === null) {
        process.stderr.write(`--origem inválida: ${origemFlag}\n`);
        return 2;
    }

    const { conversas, puladas } = lerArquivo(path, forcada);
    const resultado = importarConversas(conversas);

    process.stdout.write(
        `${conversas.length} conversa(s) lida(s): ${resultado.novas} nova(s), ${resultado.atualizadas} atualizada(s),`
            + ` ${resultado.iguais} já importada(s).\n`
            + `${resultado.descartadas} descartada(s) pelo filtro (curtas demais para ter decisão).\n`,
    );
    for (const { id, motivo } of puladas) {
        process.stderr.write(`  pulada ${id}: ${motivo}\n`);
    }

    if (resultado.arquivos.length > 0) {
        commitVault(`importar: ${resultado.arquivos.length} conversa(s) em raw/`);
    }
    const pendentes = listarPendentes().length;
    process.stdout.write(`${pendentes} conversa(s) esperando triagem (brain importar pendentes).\n`);
    return 0;
}

function status(): number {
    for (const origem of ORIGENS) {
        const entradas = Object.values(lerCursor(origem));
        if (entradas.length === 0) continue;
        const conta = (estado: string): number => entradas.filter((e) => e.estado === estado).length;
        const propostas = entradas.reduce((total, e) => total + (e.propostas ?? 0), 0);
        process.stdout.write(
            `${origem}: ${entradas.length} conversa(s) · ${conta("pendente")} pendente(s) · `
                + `${conta("triada")} triada(s) (${propostas} proposta(s)) · ${conta("descartada")} descartada(s)\n`,
        );
    }
    return 0;
}

function pendentes(args: string[]): number {
    const max = Number(flag(args, "--max") ?? MAX_PADRAO);
    if (!Number.isInteger(max) || max < 1) {
        process.stderr.write("--max precisa ser um inteiro positivo\n");
        return 2;
    }
    const lista = listarPendentes(max);
    for (const item of lista) {
        process.stdout.write(`${item.origem}\t${item.id}\n`);
    }
    return lista.length > 0 ? 0 : 1;
}

export async function run(args: string[]): Promise<number> {
    const [sub, ...rest] = args;
    try {
        switch (sub) {
            case "arquivo":
                return arquivo(rest);
            case "status":
                return status();
            case "pendentes":
                return pendentes(rest);
            case "contexto": {
                const origem = parseOrigem(rest[0]);
                if (origem === null || rest[1] === undefined) break;
                process.stdout.write(`${JSON.stringify(contextoTriagem(origem, rest[1]), null, 2)}\n`);
                return 0;
            }
            case "aplicar": {
                const origem = parseOrigem(rest[0]);
                if (origem === null || rest[1] === undefined) break;
                const input = JSON.parse(await readStdin()) as unknown;
                const resultado = await aplicarTriagem(origem, rest[1], input);
                const destinos = Object.entries(resultado.porProjeto)
                    .map(([slug, n]) => `${slug}: ${n}`)
                    .join(", ");
                process.stdout.write(
                    `${resultado.propostas} proposta(s)${destinos.length > 0 ? ` (${destinos})` : ""}`
                        + `${resultado.jaPendentes > 0 ? `, ${resultado.jaPendentes} já pendente(s)` : ""}.\n`,
                );
                for (const { titulo, motivos } of resultado.rejeitados) {
                    process.stderr.write(`  rejeitado "${titulo}": ${motivos.join("; ")}\n`);
                }
                return 0;
            }
            default:
                break;
        }
    } catch (error) {
        process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
        return 1;
    }
    printUsage(process.stderr);
    return 2;
}
