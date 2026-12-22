// Camada raw: cada conversa importada vira um arquivo em <vault>/raw/<origem>/<AAAA-MM>/.
//
// Fica FORA de projetos/, então o indexador nunca a lê: conversa bruta não entra
// na busca. Só o que passar pela triagem e for aprovado vira nota.
//
// O cursor (.brain/import/<origem>.json) lembra o que já foi importado:
//   mesmo `atualizada`  → ignora (reimportar o mesmo export não duplica);
//   `atualizada` maior  → regrava o arquivo e a conversa volta a "pendente";
//   conversa trivial    → grava em raw/, mas marca "descartada" (não gasta triagem).

import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

import { slugify } from "../notes.js";
import { formatYamlScalar } from "../vault/frontmatter.js";
import { withLockSync } from "../vault/lock.js";
import { brainHome, internalDir } from "../vault/paths.js";
// TODO: gravarAtomico mora em reels.ts mas é genérico; mover para um util comum.
import { gravarAtomico } from "../vault/reels.js";
import { ORIGENS, type Conversa, type Origem } from "./conversa.js";

/** Abaixo disso a conversa não tem como conter decisão ("traduz essa frase"). */
export const MIN_MENSAGENS = 2;
export const MIN_CARACTERES_USUARIO = 300;

const TRAVA = "importar";

export type EstadoImportacao = "pendente" | "descartada" | "triada";

export type EntradaCursor = {
    atualizada: string;
    /** Caminho relativo ao vault (ex.: raw/chatgpt/2026-12/...). */
    arquivo: string;
    titulo: string;
    estado: EstadoImportacao;
    motivo?: string | undefined;
    /** Quantas propostas a triagem gerou (só em "triada"). */
    propostas?: number | undefined;
};

export type Cursor = Record<string, EntradaCursor>;

export function rawDir(): string {
    return join(brainHome(), "raw");
}

function cursorPath(origem: Origem): string {
    return join(internalDir(), "import", `${origem}.json`);
}

export function lerCursor(origem: Origem): Cursor {
    const path = cursorPath(origem);
    if (!existsSync(path)) return {};
    try {
        const data = JSON.parse(readFileSync(path, "utf-8")) as unknown;
        return typeof data === "object" && data !== null && !Array.isArray(data) ? (data as Cursor) : {};
    } catch {
        // Cursor corrompido: tratar como vazio reimportaria tudo como "pendente" e
        // gastaria triagem de novo. Melhor parar e avisar.
        throw new Error(`Cursor de importação ilegível: ${path}. Conserte ou apague o arquivo.`);
    }
}

function gravarCursor(origem: Origem, cursor: Cursor): void {
    gravarAtomico(cursorPath(origem), `${JSON.stringify(cursor, null, 2)}\n`);
}

/** null = conversa útil; string = por que ela não vale a triagem. */
export function motivoTrivial(conversa: Conversa): string | null {
    if (conversa.origem === "memoria") {
        return null; // o dump inteiro é sobre você: sempre vale ler
    }
    if (conversa.mensagens.length < MIN_MENSAGENS) {
        return `menos de ${MIN_MENSAGENS} mensagens`;
    }
    const doUsuario = conversa.mensagens
        .filter((m) => m.autor === "usuario")
        .reduce((total, m) => total + m.texto.length, 0);
    if (doUsuario < MIN_CARACTERES_USUARIO) {
        return `menos de ${MIN_CARACTERES_USUARIO} caracteres escritos por você`;
    }
    return null;
}

const ROTULO_ORIGEM: Record<Origem, string> = {
    chatgpt: "ChatGPT",
    claude: "Claude",
    memoria: "dump de memória",
};

export function rotuloOrigem(origem: Origem): string {
    return ROTULO_ORIGEM[origem];
}

/**
 * Nome legível e estável: data + título + 6 caracteres do hash do id. O hash
 * desempata títulos iguais ("Nova conversa") sem expor o id inteiro.
 */
function nomeArquivo(conversa: Conversa): string {
    const hash = createHash("sha256").update(conversa.id).digest("hex").slice(0, 6);
    const titulo = slugify(conversa.titulo).slice(0, 50).replace(/-+$/, "");
    return `${conversa.criada.slice(0, 10)}-${titulo}-${hash}.md`;
}

export function renderRaw(conversa: Conversa): string {
    const corpo = conversa.mensagens
        .map((m) => `## ${m.autor === "usuario" ? "Você" : "Assistente"}\n\n${m.texto}`)
        .join("\n\n");
    return [
        "---",
        `origem: ${conversa.origem}`,
        `id: ${formatYamlScalar(conversa.id)}`,
        `titulo: ${formatYamlScalar(conversa.titulo)}`,
        `criada: ${conversa.criada}`,
        `atualizada: ${conversa.atualizada}`,
        "---",
        "",
        `# ${conversa.titulo}`,
        "",
        `_Conversa importada (${rotuloOrigem(conversa.origem)}). Fonte bruta: não entra na busca;`
            + " só o que você aprovar na revisão vira nota._",
        "",
        corpo,
        "",
    ].join("\n");
}

export type ResultadoImportacao = {
    novas: number;
    atualizadas: number;
    iguais: number;
    descartadas: number;
    arquivos: string[];
};

/** Grava as conversas em raw/ e atualiza o cursor. Não faz commit: quem chama decide. */
export function importarConversas(conversas: Conversa[]): ResultadoImportacao {
    const resultado: ResultadoImportacao = { novas: 0, atualizadas: 0, iguais: 0, descartadas: 0, arquivos: [] };

    return withLockSync(TRAVA, () => {
        const cursores = new Map<Origem, Cursor>();
        const cursorDe = (origem: Origem): Cursor => {
            let cursor = cursores.get(origem);
            if (cursor === undefined) {
                cursor = lerCursor(origem);
                cursores.set(origem, cursor);
            }
            return cursor;
        };

        for (const conversa of conversas) {
            const cursor = cursorDe(conversa.origem);
            const anterior = cursor[conversa.id];
            if (anterior !== undefined && anterior.atualizada >= conversa.atualizada) {
                resultado.iguais++;
                continue;
            }

            // Reimportação mantém o arquivo antigo: o título pode ter mudado no site,
            // e trocar o nome quebraria qualquer link para ele.
            const arquivo = anterior?.arquivo
                ?? relative(brainHome(), join(rawDir(), conversa.origem, conversa.criada.slice(0, 7), nomeArquivo(conversa)));
            gravarAtomico(join(brainHome(), arquivo), renderRaw(conversa));
            resultado.arquivos.push(arquivo);

            const motivo = motivoTrivial(conversa);
            cursor[conversa.id] = {
                atualizada: conversa.atualizada,
                arquivo,
                titulo: conversa.titulo,
                estado: motivo === null ? "pendente" : "descartada",
                motivo: motivo ?? undefined,
            };
            if (motivo !== null) resultado.descartadas++;
            if (anterior === undefined) resultado.novas++;
            else resultado.atualizadas++;
        }

        for (const [origem, cursor] of cursores) {
            gravarCursor(origem, cursor);
        }
        return resultado;
    });
}

export type Pendente = { origem: Origem; id: string; titulo: string; atualizada: string; arquivo: string };

/** Conversas esperando triagem, das mais recentes para as mais antigas. */
export function listarPendentes(max = Number.POSITIVE_INFINITY): Pendente[] {
    const todas: Pendente[] = [];
    for (const origem of ORIGENS) {
        for (const [id, entrada] of Object.entries(lerCursor(origem))) {
            if (entrada.estado === "pendente") {
                todas.push({ origem, id, titulo: entrada.titulo, atualizada: entrada.atualizada, arquivo: entrada.arquivo });
            }
        }
    }
    todas.sort((a, b) => b.atualizada.localeCompare(a.atualizada));
    return todas.slice(0, max);
}

/** Marca o resultado da triagem de uma conversa no cursor. */
export function marcarTriada(origem: Origem, id: string, propostas: number): void {
    withLockSync(TRAVA, () => {
        const cursor = lerCursor(origem);
        const entrada = cursor[id];
        if (entrada === undefined) {
            throw new Error(`Conversa ${origem}/${id} não está no cursor.`);
        }
        cursor[id] = { ...entrada, estado: "triada", propostas, motivo: undefined };
        gravarCursor(origem, cursor);
    });
}

/** Lê de volta uma conversa gravada em raw/, para a triagem. */
export function lerRaw(origem: Origem, id: string): { entrada: EntradaCursor; texto: string } {
    const entrada = lerCursor(origem)[id];
    if (entrada === undefined) {
        throw new Error(`Conversa ${origem}/${id} não foi importada.`);
    }
    return { entrada, texto: readFileSync(join(brainHome(), entrada.arquivo), "utf-8") };
}
