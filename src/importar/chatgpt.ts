// Parser do export do ChatGPT (conversations.json).
//
// No ChatGPT uma conversa é uma ÁRVORE, não uma lista: editar uma mensagem ou
// regenerar uma resposta cria um galho novo, e o export guarda todos os galhos em
// `mapping` (cada nó aponta para a mãe em `parent`). O fio que a pessoa viu na
// tela é o caminho de `current_node` (a última mensagem) até a raiz.
//
// Formato esperado (só os campos usados):
//   [{ id | conversation_id, title, create_time, update_time, current_node,
//      mapping: { <id>: { parent, children, message: { author: { role },
//                 content: { content_type, parts }, metadata } } } }]
// O parser é tolerante: conversa que não entende vai para `puladas`, com o motivo.

import type { Conversa, Mensagem, ResultadoParse } from "./conversa.js";

type Raw = Record<string, unknown>;

const isObject = (value: unknown): value is Raw =>
    typeof value === "object" && value !== null && !Array.isArray(value);

/** O ChatGPT grava datas em segundos desde 1970 (com fração). */
function epochToIso(value: unknown): string | null {
    return typeof value === "number" && Number.isFinite(value)
        ? new Date(value * 1000).toISOString()
        : null;
}

/**
 * Texto de uma mensagem. `parts` pode ter strings e objetos (imagens, anexos);
 * ficam só as strings. Mensagens de sistema, de ferramentas e as escondidas da
 * tela não são conversa da pessoa e saem.
 */
function toMensagem(message: unknown): Mensagem | null {
    if (!isObject(message)) {
        return null;
    }
    const role = isObject(message["author"]) ? message["author"]["role"] : undefined;
    if (role !== "user" && role !== "assistant") {
        return null;
    }
    const metadata = isObject(message["metadata"]) ? message["metadata"] : {};
    if (metadata["is_visually_hidden_from_conversation"] === true) {
        return null;
    }

    const content = isObject(message["content"]) ? message["content"] : {};
    const parts = Array.isArray(content["parts"]) ? content["parts"] : [];
    const texto = parts
        .filter((part): part is string => typeof part === "string")
        .join("\n")
        .trim();
    if (texto.length === 0) {
        return null;
    }
    return { autor: role === "user" ? "usuario" : "assistente", texto };
}

/**
 * Sem `current_node` (exports antigos), usa a folha mais recente: o nó sem
 * filhos com o maior create_time é onde a conversa terminou.
 */
function lastLeaf(mapping: Raw): string | null {
    let best: { id: string; time: number } | null = null;
    for (const [id, node] of Object.entries(mapping)) {
        if (!isObject(node)) continue;
        const children = Array.isArray(node["children"]) ? node["children"] : [];
        if (children.length > 0) continue;
        const message = isObject(node["message"]) ? node["message"] : {};
        const time = typeof message["create_time"] === "number" ? message["create_time"] : 0;
        if (best === null || time > best.time) best = { id, time };
    }
    return best?.id ?? null;
}

/** Do último nó até a raiz, seguindo `parent`; depois inverte para a ordem de leitura. */
function mainThread(mapping: Raw, leafId: string): Mensagem[] {
    const thread: Mensagem[] = [];
    const visited = new Set<string>(); // protege contra um `parent` circular num export corrompido
    let current: string | null = leafId;

    while (current !== null && !visited.has(current)) {
        visited.add(current);
        const node: unknown = mapping[current];
        if (!isObject(node)) break;
        const mensagem = toMensagem(node["message"]);
        if (mensagem !== null) thread.push(mensagem);
        current = typeof node["parent"] === "string" ? node["parent"] : null;
    }
    return thread.reverse();
}

export function parseChatGpt(input: unknown): ResultadoParse {
    const resultado: ResultadoParse = { conversas: [], puladas: [] };
    if (!Array.isArray(input)) {
        resultado.puladas.push({ id: "(arquivo)", motivo: "o export não é uma lista de conversas" });
        return resultado;
    }

    input.forEach((raw: unknown, position) => {
        const item = isObject(raw) ? raw : {};
        const idValue = item["conversation_id"] ?? item["id"];
        const id = typeof idValue === "string" && idValue.length > 0 ? idValue : `(posição ${position + 1})`;

        const mapping = item["mapping"];
        if (!isObject(mapping)) {
            resultado.puladas.push({ id, motivo: "sem `mapping`" });
            return;
        }
        const leaf = typeof item["current_node"] === "string" ? item["current_node"] : lastLeaf(mapping);
        if (leaf === null) {
            resultado.puladas.push({ id, motivo: "não achei onde a conversa termina" });
            return;
        }

        const mensagens = mainThread(mapping, leaf);
        if (mensagens.length === 0) {
            resultado.puladas.push({ id, motivo: "nenhuma mensagem de texto" });
            return;
        }

        const criada = epochToIso(item["create_time"]) ?? new Date(0).toISOString();
        const conversa: Conversa = {
            origem: "chatgpt",
            id,
            titulo: typeof item["title"] === "string" && item["title"].trim().length > 0
                ? item["title"].trim()
                : "(sem título)",
            criada,
            atualizada: epochToIso(item["update_time"]) ?? criada,
            mensagens,
        };
        resultado.conversas.push(conversa);
    });

    return resultado;
}
