// Parser do export do Claude (conversations.json).
//
// Bem mais simples que o do ChatGPT: cada conversa já é uma lista em ordem.
//   [{ uuid, name, created_at, updated_at,
//      chat_messages: [{ sender: "human" | "assistant", text, content: [{ type, text }] }] }]
// O texto vem em `text` em alguns exports e em blocos `content` em outros; os dois
// são aceitos. Blocos que não são texto (anexos, uso de ferramentas) saem.

import type { Conversa, Mensagem, ResultadoParse } from "./conversa.js";

type Raw = Record<string, unknown>;

const isObject = (value: unknown): value is Raw =>
    typeof value === "object" && value !== null && !Array.isArray(value);

/** Datas do Claude já vêm em ISO; só normaliza (e recusa o que não é data). */
function toIso(value: unknown): string | null {
    if (typeof value !== "string") return null;
    const time = Date.parse(value);
    return Number.isNaN(time) ? null : new Date(time).toISOString();
}

function textoDaMensagem(message: Raw): string {
    if (Array.isArray(message["content"])) {
        const blocos = message["content"]
            .filter((bloco): bloco is Raw => isObject(bloco) && bloco["type"] === "text")
            .map((bloco) => (typeof bloco["text"] === "string" ? bloco["text"] : ""));
        const juntos = blocos.join("\n").trim();
        if (juntos.length > 0) return juntos;
    }
    return typeof message["text"] === "string" ? message["text"].trim() : "";
}

function toMensagem(raw: unknown): Mensagem | null {
    if (!isObject(raw)) return null;
    const sender = raw["sender"];
    if (sender !== "human" && sender !== "assistant") return null;
    const texto = textoDaMensagem(raw);
    return texto.length === 0 ? null : { autor: sender === "human" ? "usuario" : "assistente", texto };
}

export function parseClaude(input: unknown): ResultadoParse {
    const resultado: ResultadoParse = { conversas: [], puladas: [] };
    if (!Array.isArray(input)) {
        resultado.puladas.push({ id: "(arquivo)", motivo: "o export não é uma lista de conversas" });
        return resultado;
    }

    input.forEach((raw: unknown, position) => {
        const item = isObject(raw) ? raw : {};
        const id = typeof item["uuid"] === "string" && item["uuid"].length > 0
            ? item["uuid"]
            : `(posição ${position + 1})`;

        if (!Array.isArray(item["chat_messages"])) {
            resultado.puladas.push({ id, motivo: "sem `chat_messages`" });
            return;
        }
        const mensagens = item["chat_messages"]
            .map(toMensagem)
            .filter((m): m is Mensagem => m !== null);
        if (mensagens.length === 0) {
            resultado.puladas.push({ id, motivo: "nenhuma mensagem de texto" });
            return;
        }

        const criada = toIso(item["created_at"]) ?? new Date(0).toISOString();
        const conversa: Conversa = {
            origem: "claude",
            id,
            titulo: typeof item["name"] === "string" && item["name"].trim().length > 0
                ? item["name"].trim()
                : "(sem título)",
            criada,
            atualizada: toIso(item["updated_at"]) ?? criada,
            mensagens,
        };
        resultado.conversas.push(conversa);
    });

    return resultado;
}
