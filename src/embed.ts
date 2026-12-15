// Transforma texto em vetor, chamando o Ollama que roda localmente.
// Isolado num módulo próprio porque tanto a indexação quanto a busca precisam dele.

const DEFAULT_OLLAMA_HOST = "http://localhost:11434";
const DEFAULT_EMBED_TIMEOUT_MS = 15_000;

// Timeout para embeddings em lote (indexação, revisão de similares). Com o pool de
// concorrência, o Ollama na CPU atende ~1 pedido por vez: o último da fila espera os
// outros terminarem, e esse tempo parado conta no relógio. Medido em 2026-12-15:
// 4 pedidos paralelos de ~1800 chars levaram até 18s — estourando os 15s da busca.
// A busca interativa segue com 15s para cair rápido no plano B se o Ollama travar.
export const BULK_EMBED_TIMEOUT_MS = 60_000;
const DEFAULT_STATUS_TIMEOUT_MS = 3_000;

// bge-m3: modelo multilíngue (1024 dimensões). Substituiu o nomic-embed-text,
// que é treinado em inglês e não separava bem os assuntos das notas em português.
// Trocar de modelo invalida o índice inteiro — rodar `npm run ingest` de novo.
export const EMBEDDING_MODEL = "bge-m3";

/** Aviso exibido quando a busca cai para o plano B lexical (BM25). */
export const SEMANTIC_FALLBACK_WARNING =
    "⚠ Busca semântica indisponível (Ollama/bge-m3 fora do ar): resultados por palavra-chave, menos precisos.";

export class EmbeddingUnavailableError extends Error {
    readonly reason: string;

    constructor(reason: string, options?: ErrorOptions) {
        super(reason, options);
        this.name = "EmbeddingUnavailableError";
        this.reason = reason;
    }
}

export function ollamaHost(): string {
    const raw = process.env["OLLAMA_HOST"]?.trim();
    const base = raw !== undefined && raw.length > 0 ? raw : DEFAULT_OLLAMA_HOST;
    return base.replace(/\/+$/, "");
}

function ollamaTimeoutMs(defaultMs: number): number {
    const raw = process.env["OLLAMA_TIMEOUT_MS"]?.trim();
    if (raw === undefined || raw.length === 0) {
        return defaultMs;
    }
    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : defaultMs;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function extractErrorCode(error: unknown): string | undefined {
    if (typeof error !== "object" || error === null) {
        return undefined;
    }
    if ("code" in error && typeof error.code === "string") {
        return error.code;
    }
    if ("cause" in error) {
        const fromCause = extractErrorCode(error.cause);
        if (fromCause !== undefined) {
            return fromCause;
        }
    }
    if ("errors" in error && Array.isArray(error.errors)) {
        for (const inner of error.errors) {
            const fromInner = extractErrorCode(inner);
            if (fromInner !== undefined) {
                return fromInner;
            }
        }
    }
    return undefined;
}

function isTimeoutError(error: unknown): boolean {
    if (extractErrorCode(error) === "ETIMEDOUT") {
        return true;
    }
    if (typeof error === "object" && error !== null && "name" in error) {
        return error.name === "TimeoutError" || error.name === "AbortError";
    }
    return false;
}

function describeFetchError(error: unknown, host: string): string {
    const code = extractErrorCode(error);
    if (code === "ECONNREFUSED") {
        return `conexão recusada em ${host}`;
    }
    if (code === "ENOTFOUND") {
        return `host não encontrado (${host})`;
    }
    if (isTimeoutError(error)) {
        return `tempo esgotado ao conectar em ${host}`;
    }
    const detail = error instanceof Error ? error.message : String(error);
    return `falha de conexão com ${host} (${code ?? detail})`;
}

export async function embed(
    text: string,
    options: { timeoutMs?: number } = {},
): Promise<number[]> {
    const host = ollamaHost();
    // OLLAMA_TIMEOUT_MS, quando definido, vence o padrão de quem chamou.
    const timeout = ollamaTimeoutMs(options.timeoutMs ?? DEFAULT_EMBED_TIMEOUT_MS);
    let response: Response;

    try {
        response = await fetch(`${host}/api/embeddings`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                model: EMBEDDING_MODEL,
                prompt: text,
            }),
            signal: AbortSignal.timeout(timeout),
        });
    } catch (error) {
        throw new EmbeddingUnavailableError(describeFetchError(error, host), { cause: error });
    }

    if (!response.ok) {
        const body = await response.text().catch(() => "");
        if (response.status === 404 || /not found/i.test(body)) {
            throw new EmbeddingUnavailableError(
                `modelo "${EMBEDDING_MODEL}" ausente no Ollama em ${host} (status ${response.status})`,
            );
        }
        const suffix = body.trim().length > 0 ? `: ${body.trim().slice(0, 160)}` : "";
        throw new EmbeddingUnavailableError(
            `Ollama respondeu status ${response.status} em ${host}${suffix}`,
        );
    }

    let data: unknown;
    try {
        data = await response.json();
    } catch (error) {
        if (isTimeoutError(error)) {
            throw new EmbeddingUnavailableError(
                `tempo esgotado ao ler resposta do Ollama em ${host}`,
                { cause: error },
            );
        }
        throw new EmbeddingUnavailableError(
            `resposta inválida do Ollama em ${host} (JSON malformado)`,
            { cause: error },
        );
    }

    if (!isPlainObject(data)) {
        throw new EmbeddingUnavailableError(
            `resposta inválida do Ollama em ${host} (esperado objeto JSON)`,
        );
    }

    const embedding = data["embedding"];
    if (
        !Array.isArray(embedding)
        || embedding.length === 0
        || !embedding.every((value): value is number => typeof value === "number")
    ) {
        throw new EmbeddingUnavailableError(
            `resposta inválida do Ollama em ${host} (vetor vazio ou ausente)`,
        );
    }

    return embedding;
}

/** Verifica se o Ollama responde em `/api/tags` e se o modelo configurado está instalado. */
export async function embeddingStatus(): Promise<{ ok: boolean; reason?: string }> {
    const host = ollamaHost();
    const timeout = ollamaTimeoutMs(DEFAULT_STATUS_TIMEOUT_MS);
    let response: Response;

    try {
        response = await fetch(`${host}/api/tags`, {
            signal: AbortSignal.timeout(timeout),
        });
    } catch (error) {
        return { ok: false, reason: describeFetchError(error, host) };
    }

    if (!response.ok) {
        return { ok: false, reason: `Ollama respondeu status ${response.status} em ${host}` };
    }

    let data: unknown;
    try {
        data = await response.json();
    } catch (error) {
        if (isTimeoutError(error)) {
            return { ok: false, reason: `tempo esgotado ao ler /api/tags em ${host}` };
        }
        return { ok: false, reason: `resposta inválida de /api/tags em ${host}` };
    }

    if (!isPlainObject(data) || !Array.isArray(data["models"])) {
        return { ok: false, reason: `resposta inválida de /api/tags em ${host}` };
    }

    const hasModel = data["models"].some((entry) => {
        if (!isPlainObject(entry)) {
            return false;
        }
        const candidates = [entry["name"], entry["model"]].filter(
            (value): value is string => typeof value === "string",
        );
        return candidates.some(
            (name) => name === EMBEDDING_MODEL || name.startsWith(`${EMBEDDING_MODEL}:`),
        );
    });

    if (!hasModel) {
        return {
            ok: false,
            reason: `modelo "${EMBEDDING_MODEL}" ausente no Ollama em ${host}`,
        };
    }

    return { ok: true };
}
