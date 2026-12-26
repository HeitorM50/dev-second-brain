// Quantas vezes o segundo cérebro foi consultado. Existe para responder "isto está sendo
// lido?": em dezembro de 2026 entraram 143 decisões e houve 18 buscas, e ninguém via.
// Guarda só data e projeto. O texto da pergunta nunca é gravado.

import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { internalDir } from "./vault/paths.js";

function arquivo(): string {
    return join(internalDir(), "leituras.jsonl");
}

/** `vault` = onde buscou; `de` = projeto da sessão que buscou. Nunca lança. */
export function registrarLeitura(vault: string | undefined, de: string | undefined, em = new Date()): void {
    try {
        mkdirSync(internalDir(), { recursive: true });
        appendFileSync(arquivo(), `${JSON.stringify({ em: em.toISOString(), vault, de })}\n`, "utf-8");
    } catch {
        // Contagem é acessório: não pode derrubar uma busca.
    }
}

export function contarLeituras(dias = 30, agora = new Date()): number {
    if (!existsSync(arquivo())) {
        return 0;
    }
    const limite = new Date(agora.getTime() - dias * 86_400_000).toISOString();
    return readFileSync(arquivo(), "utf-8").split("\n").filter((linha) => {
        try {
            return (JSON.parse(linha) as { em?: string }).em !== undefined
                && (JSON.parse(linha) as { em: string }).em >= limite;
        } catch {
            return false;
        }
    }).length;
}
