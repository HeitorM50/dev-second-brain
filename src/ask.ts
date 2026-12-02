// Passo 5, primeira metade: recebe uma pergunta e mostra os trechos mais
// relevantes. Ainda sem LLM — aqui dá para ver a busca crua.
//
// Uso:  npm run ask -- "sua pergunta"                  (busca em todos os vaults)
//       npm run ask -- --vault taskflow "sua pergunta" (busca em um vault só)

import {
    EMBEDDING_MODEL,
    EmbeddingUnavailableError,
    SEMANTIC_FALLBACK_WARNING,
    embed,
} from "./embed.js";
import { recordHealth } from "./health.js";
import { getSearchable, hybridSearch, lexicalSearch, listVaults, type SearchHit } from "./store.js";

const HITS_TO_SHOW = 3;

const args = process.argv.slice(2);

let vault: string | undefined;
if (args[0] === "--vault") {
    vault = args[1];
    args.splice(0, 2);
}

const question = args.join(" ").trim();

if (question.length === 0) {
    console.error('Uso: npm run ask -- [--vault <nome>] "sua pergunta"');
    console.error(`Vaults disponíveis: ${listVaults().join(", ") || "(nenhum — rode npm run ingest)"}`);
    process.exit(1);
}

const searchable = getSearchable(vault);
const chunks = searchable.chunks;

if (chunks.length === 0) {
    console.error(
        vault === undefined
            ? "Nenhum índice encontrado. Rode `npm run ingest` primeiro."
            : `Vault "${vault}" não tem índice. Disponíveis: ${listVaults().join(", ")}`,
    );
    process.exit(1);
}

let hits: SearchHit[];
let lexicalFallback = false;

try {
    const questionEmbedding = await embed(question);
    recordHealth("ollama", true, EMBEDDING_MODEL);
    hits = hybridSearch(question, questionEmbedding, searchable, HITS_TO_SHOW);
} catch (error) {
    if (!(error instanceof EmbeddingUnavailableError)) {
        throw error;
    }
    recordHealth("ollama", false, error.message);
    hits = lexicalSearch(searchable, question, HITS_TO_SHOW);
    lexicalFallback = true;
}

const scope = vault === undefined ? `todos os vaults (${listVaults().join(", ")})` : `vault ${vault}`;
if (lexicalFallback) {
    console.log(`\n${SEMANTIC_FALLBACK_WARNING}`);
}
console.log(`\nPergunta: ${question}`);
console.log(`Buscando em ${scope} — ${chunks.length} chunks\n`);

if (hits.length === 0) {
    console.log("Nenhum trecho encontrado com esses termos.\n");
}

for (const hit of hits) {
    const scoreLabel = lexicalFallback
        ? `[bm25 ${hit.bm25.toFixed(2)} | termos ${(hit.coverage * 100).toFixed(0)}%]`
        : `[sem ${hit.cosine.toFixed(3)} | termos ${(hit.coverage * 100).toFixed(0)}%]`;
    console.log(`${scoreLabel} ${hit.vault}/${hit.source}`);
    // Pula a primeira linha (o carimbo "Fonte:") e mostra um trecho do conteúdo.
    const preview = hit.text.split("\n").slice(1).join("\n").trim().slice(0, 180);
    console.log(`${preview}\n`);
}
