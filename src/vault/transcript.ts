import { readFileSync } from "node:fs";

/** Limite padrão de caracteres do texto enviado ao modelo (fica com o final da conversa). */
export const TRANSCRIPT_MAX_CHARS = 40_000;

export type TranscriptResumo = {
    /** Quantidade de mensagens reais do usuário (sem saída de ferramenta nem texto injetado). */
    mensagensUsuario: number;
    /** Conversa em texto corrido ("Usuário: ..." / "Assistente: ..."), limitada a `maxChars`. */
    texto: string;
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Junta só os blocos `text` de um `message.content` (string ou lista de blocos). */
function textoDoConteudo(content: unknown): string {
    if (typeof content === "string") {
        return content.trim();
    }
    if (!Array.isArray(content)) {
        return "";
    }

    const partes: string[] = [];
    for (const bloco of content) {
        if (isPlainObject(bloco) && bloco["type"] === "text" && typeof bloco["text"] === "string") {
            const texto = bloco["text"].trim();
            if (texto.length > 0) {
                partes.push(texto);
            }
        }
    }
    return partes.join("\n").trim();
}

/** Texto injetado pelo próprio Claude Code (lembretes, comandos locais) não é fala do usuário. */
function pareceTextoInjetado(texto: string): boolean {
    return /^<(system-reminder|command-name|command-message|local-command|user-prompt-submit-hook)/.test(
        texto,
    );
}

/**
 * Lê o transcript JSONL do Claude Code e extrai só o texto das mensagens do usuário e do
 * assistente: ignora saídas de ferramenta, `thinking`, mensagens meta e sidechains.
 * Linhas inválidas são puladas. Lança erro se o arquivo não existir ou não puder ser lido;
 * um arquivo legível sem mensagens devolve `mensagensUsuario: 0`.
 */
export function lerTranscript(
    caminho: string,
    maxChars: number = TRANSCRIPT_MAX_CHARS,
): TranscriptResumo {
    // Erro de leitura NÃO é transcript vazio: deixa o erro subir para quem chama registrar a falha.
    const bruto = readFileSync(caminho, "utf-8");

    const blocos: string[] = [];
    let mensagensUsuario = 0;

    for (const linha of bruto.split("\n")) {
        if (linha.trim().length === 0) {
            continue;
        }

        let entrada: unknown;
        try {
            entrada = JSON.parse(linha);
        } catch {
            continue;
        }
        if (!isPlainObject(entrada)) {
            continue;
        }

        const tipo = entrada["type"];
        if (tipo !== "user" && tipo !== "assistant") {
            continue;
        }
        if (entrada["isMeta"] === true || entrada["isSidechain"] === true) {
            continue;
        }

        const mensagem = entrada["message"];
        if (!isPlainObject(mensagem)) {
            continue;
        }

        const texto = textoDoConteudo(mensagem["content"]);
        if (texto.length === 0) {
            continue;
        }

        if (tipo === "user") {
            if (pareceTextoInjetado(texto)) {
                continue;
            }
            mensagensUsuario++;
            blocos.push(`Usuário: ${texto}`);
        } else {
            blocos.push(`Assistente: ${texto}`);
        }
    }

    let texto = blocos.join("\n\n");
    if (texto.length > maxChars) {
        texto = texto.slice(texto.length - maxChars);
    }

    return { mensagensUsuario, texto };
}
