// Dump de memória: o texto que um assistente devolve quando você pede "me diga
// tudo o que você sabe sobre mim". Não tem formato fixo, então vira uma Conversa
// com uma única mensagem; a triagem lê o texto como lê qualquer conversa.
//
// O id vem do CONTEÚDO (hash), não do nome do arquivo: colar o mesmo dump de novo
// não duplica, e um dump diferente com o mesmo nome de arquivo conta como novo.

import { createHash } from "node:crypto";

import type { Conversa, ResultadoParse } from "./conversa.js";

export function parseMemoria(texto: string, nomeArquivo: string, quando: Date): ResultadoParse {
    const limpo = texto.replace(/\r\n/g, "\n").trim();
    if (limpo.length === 0) {
        return { conversas: [], puladas: [{ id: nomeArquivo, motivo: "arquivo vazio" }] };
    }

    const id = `memoria-${createHash("sha256").update(limpo).digest("hex").slice(0, 16)}`;
    const iso = quando.toISOString();
    const conversa: Conversa = {
        origem: "memoria",
        id,
        titulo: `Memória importada (${nomeArquivo})`,
        criada: iso,
        atualizada: iso,
        mensagens: [{ autor: "assistente", texto: limpo }],
    };
    return { conversas: [conversa], puladas: [] };
}
