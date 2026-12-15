// Comparação de um texto com as notas já registradas: "isso já existe?".
//
// Extraída da ferramenta MCP `review_decisions` para que o MCP e o `brain revisar`
// usem exatamente a mesma busca (semântica, com plano B por palavra-chave) e não haja
// duas implementações para manter.

import { mapWithConcurrency } from "./concurrency.js";
import { BULK_EMBED_TIMEOUT_MS, EMBEDDING_MODEL, EmbeddingUnavailableError, embed } from "./embed.js";
import { recordHealth } from "./health.js";
import { hybridSearch, lexicalSearch, type Searchable, type SearchHit } from "./store.js";

// Duas notas por decisão bastam para julgar "isso já está registrado?". Mais que isso
// enche o contexto sem acrescentar informação — a terceira já costuma ser ruído.
export const REVIEW_NEIGHBORS = 2;

// Ponto ótimo medido no indexador; mesma razão vale aqui (embeddar é limitado por CPU).
const CONCURRENCY = Number(process.env["EMBED_CONCURRENCY"] ?? 4);

/**
 * As notas distintas mais próximas de um texto.
 *
 * A busca devolve TRECHOS, e uma nota longa costuma ocupar várias das primeiras
 * posições — o que responderia "as duas mais parecidas" com o mesmo arquivo duas vezes.
 * Para revisar duplicata o que importa é quais NOTAS já falam do assunto, então aqui
 * pedimos com folga e ficamos só com o melhor trecho de cada arquivo.
 */
function dedupeBySource(hits: SearchHit[], limit: number): SearchHit[] {
    const bestPerSource: SearchHit[] = [];
    const seen = new Set<string>();

    for (const hit of hits) {
        const key = `${hit.vault}/${hit.source}`;
        if (seen.has(key)) {
            continue;
        }
        seen.add(key);
        bestPerSource.push(hit);
        if (bestPerSource.length === limit) {
            break;
        }
    }

    return bestPerSource;
}

function nearestNotes(searchable: Searchable, text: string, embedding: number[]): SearchHit[] {
    const hits = hybridSearch(text, embedding, searchable, REVIEW_NEIGHBORS * 4);
    return dedupeBySource(hits, REVIEW_NEIGHBORS);
}

function nearestNotesLexical(searchable: Searchable, text: string): SearchHit[] {
    const hits = lexicalSearch(searchable, text, REVIEW_NEIGHBORS * 4);
    return dedupeBySource(hits, REVIEW_NEIGHBORS);
}

export type NearestNotesResult = {
    /** `true` quando os embeddings estavam indisponíveis e a busca foi só por palavra-chave. */
    lexicalFallback: boolean;
    /** Na mesma ordem de `texts`: até `REVIEW_NEIGHBORS` notas distintas por texto. */
    neighbours: SearchHit[][];
};

/**
 * Para cada texto, as notas existentes mais próximas.
 *
 * Embedding indisponível (Ollama fora do ar) NÃO é erro: registra a falha na saúde e cai
 * no plano B lexical. Qualquer outro erro é relançado para quem chamou decidir.
 */
export async function findNearestNotes(
    searchable: Searchable,
    texts: string[],
): Promise<NearestNotesResult> {
    let embeddings: number[][] | null = null;
    let lexicalFallback = false;

    try {
        embeddings = await mapWithConcurrency(texts, CONCURRENCY, (text) => embed(text, { timeoutMs: BULK_EMBED_TIMEOUT_MS }));
        recordHealth("ollama", true, EMBEDDING_MODEL);
    } catch (error) {
        if (!(error instanceof EmbeddingUnavailableError)) {
            throw error;
        }
        recordHealth("ollama", false, error.message);
        lexicalFallback = true;
    }

    const neighbours = texts.map((text, index) => (
        lexicalFallback
            ? nearestNotesLexical(searchable, text)
            : nearestNotes(searchable, text, embeddings?.[index] ?? [])
    ));

    return { lexicalFallback, neighbours };
}
