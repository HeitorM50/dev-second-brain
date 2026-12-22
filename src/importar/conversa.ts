// Formato único de conversa importada (Fase B: importar conversas de LLMs).
//
// Cada site exporta de um jeito (ChatGPT: árvore `mapping`; Claude: lista
// `chat_messages`). Os parsers convertem tudo para `Conversa`, e o resto do
// pipeline — gravar em raw/, triagem, propostas — só conhece este formato.

/** "memoria" = dump colado de "tudo o que você sabe sobre mim", sem formato fixo. */
export type Origem = "chatgpt" | "claude" | "memoria";

export const ORIGENS: readonly Origem[] = ["chatgpt", "claude", "memoria"];

export type Mensagem = {
    autor: "usuario" | "assistente";
    texto: string;
};

export type Conversa = {
    origem: Origem;
    /** Id da conversa no site de origem — a chave para não importar duas vezes. */
    id: string;
    titulo: string;
    /** ISO 8601 (UTC). */
    criada: string;
    /** ISO 8601 (UTC). Muda quando a conversa continua; serve para reimportar. */
    atualizada: string;
    mensagens: Mensagem[];
};

/**
 * Resultado de um parser: o que deu para ler e o que foi pulado, com o motivo.
 * Um export tem centenas de conversas; uma malformada não pode derrubar as outras.
 */
export type ResultadoParse = {
    conversas: Conversa[];
    puladas: { id: string; motivo: string }[];
};
