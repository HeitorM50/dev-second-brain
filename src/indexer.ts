// Passos 1 a 4 do pipeline: ler as notas, fatiar, embeddar e salvar o índice.
//
// Módulo chamável, não script — o CLI (ingest.ts) e o servidor MCP usam as mesmas
// funções, para que reindexar automaticamente produza exatamente o mesmo resultado
// que reindexar à mão.

import { readFileSync, statSync } from "node:fs";

import { mapWithConcurrency } from "./concurrency.js";
import { parseFrontmatter, type NoteMeta } from "./frontmatter.js";
import { BULK_EMBED_TIMEOUT_MS, embed, EMBEDDING_MODEL } from "./embed.js";
import { hashText, loadEmbeddingCache, loadIndex, saveIndex, type IndexedChunk } from "./store.js";
import { semAvisoDeRelacao } from "./vault/relacao.js";
import { listVaultFiles, type VaultConfig } from "./vaults.js";

const MIN_CHUNK_LENGTH = 120;

// Teto de tamanho. Duas razões: seções muito longas estouram a janela de contexto do
// modelo (o Ollama responde 500), e um vetor único para 20 páginas vira uma média sem
// foco, que não se parece bem com pergunta nenhuma.
const MAX_CHUNK_LENGTH = 2000;

// Ponto ótimo medido nesta máquina. Ajustável para experimentar: EMBED_CONCURRENCY=8
const CONCURRENCY = Number(process.env["EMBED_CONCURRENCY"] ?? 4);

function chunkByHeading(content: string): string[] {
    const lines = content.split("\n");
    const chunks: string[] = [];
    let current: string[] = [];

    for (const line of lines){
        if (line.startsWith("#") && current.length > 0){
            chunks.push(current.join("\n").trim());
            current = [];
        }
        current.push(line);
    }
    if (current.length > 0){
        chunks.push(current.join("\n").trim());
    }
    return chunks;
}

function mergeSmallChunks(chunks: string[], minLength: number): string[] {
    const merged: string[] = [];

    for (const chunk of chunks){
        const previous = merged[merged.length -1];
        // Funde nos dois sentidos: quando o chunk atual é pequeno, e também
        // quando o anterior é pequeno (caso do título solto no topo do arquivo,
        // que não tem um anterior para se fundir).
        const shouldMerge = previous !== undefined
            && (chunk.length < minLength || previous.length < minLength);

        if (shouldMerge){
            merged[merged.length -1] = `${previous}\n\n${chunk}`;
        } else {
            merged.push(chunk);
        }
    }
    return merged;
}

/**
 * Divide trechos longos demais, preferindo quebrar entre parágrafos. O título da
 * seção é repetido no início de cada pedaço para que nenhum deles perca o contexto
 * de onde veio.
 */
function splitLargeChunks(chunks: string[], maxLength: number): string[] {
    const result: string[] = [];

    for (const chunk of chunks) {
        if (chunk.length <= maxLength) {
            result.push(chunk);
            continue;
        }

        const firstLine = chunk.split("\n")[0] ?? "";
        const heading = firstLine.startsWith("#") ? firstLine : "";
        const paragraphs = chunk.split(/\n\s*\n/);

        let current = "";
        const flush = (): void => {
            const trimmed = current.trim();
            if (trimmed.length > 0) {
                // Do segundo pedaço em diante, recoloca o título como contexto.
                const needsHeading = heading !== "" && result.length > 0 && !trimmed.startsWith(heading);
                result.push(needsHeading ? `${heading}\n\n${trimmed}` : trimmed);
            }
            current = "";
        };

        for (const paragraph of paragraphs) {
            // Parágrafo isolado maior que o teto (tabela longa, bloco de código):
            // não há fronteira natural, corta na marra.
            if (paragraph.length > maxLength) {
                flush();
                for (let start = 0; start < paragraph.length; start += maxLength) {
                    current = paragraph.slice(start, start + maxLength);
                    flush();
                }
                continue;
            }

            if (current.length > 0 && current.length + paragraph.length + 2 > maxLength) {
                flush();
            }
            current = current.length === 0 ? paragraph : `${current}\n\n${paragraph}`;
        }
        flush();
    }

    return result;
}

/** Resumo do estado das fontes, usado para detectar mudanças sem reler os arquivos. */
export type SourceStats = {
    fileCount: number;
    /** Data de modificação mais recente entre todos os arquivos, em milissegundos. */
    maxMtimeMs: number;
};

export function collectSourceStats(files: { path: string }[]): SourceStats {
    let maxMtimeMs = 0;
    for (const file of files) {
        const { mtimeMs } = statSync(file.path);
        if (mtimeMs > maxMtimeMs) {
            maxMtimeMs = mtimeMs;
        }
    }
    return { fileCount: files.length, maxMtimeMs };
}

/**
 * O índice salvo está desatualizado em relação às notas?
 *
 * Compara contagem de arquivos e a data de modificação mais recente. A contagem
 * pega criação e remoção de notas; a data pega edições. Ambas são baratas — são
 * chamadas de `stat`, sem ler conteúdo.
 */
export function isVaultStale(vault: string, config: VaultConfig): boolean {
    const index = loadIndex(vault);
    if (index === null || index.model !== EMBEDDING_MODEL || index.sources === undefined) {
        return true;
    }

    const current = collectSourceStats(listVaultFiles(vault, config));
    return current.fileCount !== index.sources.fileCount
        || current.maxMtimeMs > index.sources.maxMtimeMs;
}

export type IngestResult = {
    vault: string;
    fileCount: number;
    chunkCount: number;
    computed: number;
    reused: number;
    failures: string[];
    elapsedSeconds: number;
};

/** Reconstrói o índice de um vault, reaproveitando os embeddings do que não mudou. */
export async function buildVaultIndex(vault: string, config: VaultConfig): Promise<IngestResult> {
    const startedAt = Date.now();
    const files = listVaultFiles(vault, config);

    const previous = loadIndex(vault);
    // Embeddings já calculados numa execução anterior, indexados pelo hash do texto.
    // Vem vazio se o índice não existe ou se foi gerado por outro modelo.
    const cache = loadEmbeddingCache(vault, EMBEDDING_MODEL);

    // 1) Fatiar tudo primeiro, sem embeddar nada.
    type PendingChunk = { source: string; meta: NoteMeta; text: string; hash: string };
    const pending: PendingChunk[] = [];

    for (const file of files) {
        const raw = readFileSync(file.path, "utf-8");
        // O front-matter sai do texto embeddado: é metadado estruturado, não conteúdo.
        const { meta, body } = parseFrontmatter(raw);
        const content = semAvisoDeRelacao(body);
        // Ordem importa: juntar os pequenos primeiro, depois dividir os grandes —
        // o inverso faria a fusão desfazer as divisões recém-criadas.
        const rawChunks = chunkByHeading(content);
        const merged = mergeSmallChunks(rawChunks, MIN_CHUNK_LENGTH);
        const chunks = splitLargeChunks(merged, MAX_CHUNK_LENGTH);

        for (const chunk of chunks){
            const text = `Fonte: ${file.label}\n${chunk}`;
            pending.push({ source: file.label, meta, text, hash: hashText(text) });
        }
    }

    // 2) Separar o que já está no cache do que precisa ser calculado.
    const toCompute = pending.filter((chunk) => !cache.has(chunk.hash));

    // 3) Embeddar só os novos, em paralelo. Falhas transitórias são registradas
    //    para nunca sobrescrever nem perder trechos que o índice anterior já tinha.
    const failures: string[] = [];
    const failedSources = new Set<string>();
    const computedEmbeddings = await mapWithConcurrency(
        toCompute,
        CONCURRENCY,
        async (chunk) => {
            try {
                return await embed(chunk.text, { timeoutMs: BULK_EMBED_TIMEOUT_MS });
            } catch (error) {
                const detail = error instanceof Error ? error.message : String(error);
                failures.push(`${chunk.source} (${chunk.text.length} chars): ${detail}`);
                failedSources.add(chunk.source);
                return null;
            }
        },
    );

    let computedCount = 0;
    toCompute.forEach((chunk, position) => {
        const embedding = computedEmbeddings[position];
        if (embedding !== null && embedding !== undefined) {
            cache.set(chunk.hash, embedding);
            computedCount++;
        }
    });

    // 4) Sem falhas: monta e salva o índice completo com estatísticas atualizadas.
    if (failures.length === 0) {
        const chunks: IndexedChunk[] = [];
        for (const chunk of pending) {
            const embedding = cache.get(chunk.hash);
            if (embedding !== undefined) {
                chunks.push({
                    vault, source: chunk.source, meta: chunk.meta,
                    text: chunk.text, hash: chunk.hash, embedding,
                });
            }
        }

        saveIndex(vault, chunks, EMBEDDING_MODEL, collectSourceStats(files));

        return {
            vault,
            fileCount: files.length,
            chunkCount: chunks.length,
            computed: computedCount,
            reused: pending.length - toCompute.length,
            failures,
            elapsedSeconds: (Date.now() - startedAt) / 1000,
        };
    }

    // 5) Houve falha durante a reindexação: nunca permitir perda de trechos anteriores.
    if (previous !== null && previous.model !== EMBEDDING_MODEL) {
        // Modelo diferente: não mistura vetores incompatíveis nem apaga o índice antigo.
        return {
            vault,
            fileCount: files.length,
            chunkCount: previous.chunks.length,
            computed: computedCount,
            reused: 0,
            failures,
            elapsedSeconds: (Date.now() - startedAt) / 1000,
        };
    }

    if (previous !== null && computedCount === 0) {
        // Nenhum novo embedding foi calculado: preserva o índice anterior em disco.
        return {
            vault,
            fileCount: files.length,
            chunkCount: previous.chunks.length,
            computed: 0,
            reused: pending.length - toCompute.length,
            failures,
            elapsedSeconds: (Date.now() - startedAt) / 1000,
        };
    }

    const previousBySource = new Map<string, IndexedChunk[]>();
    if (previous !== null) {
        for (const oldChunk of previous.chunks) {
            const list = previousBySource.get(oldChunk.source);
            if (list === undefined) {
                previousBySource.set(oldChunk.source, [oldChunk]);
            } else {
                list.push(oldChunk);
            }
        }
    }

    const pendingBySource = new Map<string, PendingChunk[]>();
    for (const chunk of pending) {
        const list = pendingBySource.get(chunk.source);
        if (list === undefined) {
            pendingBySource.set(chunk.source, [chunk]);
        } else {
            list.push(chunk);
        }
    }

    const mergedChunks: IndexedChunk[] = [];
    for (const file of files) {
        const source = file.label;
        if (failedSources.has(source)) {
            const oldChunks = previousBySource.get(source);
            if (oldChunks !== undefined && oldChunks.length > 0) {
                mergedChunks.push(...oldChunks);
                continue;
            }
        }

        for (const chunk of pendingBySource.get(source) ?? []) {
            const embedding = cache.get(chunk.hash);
            if (embedding !== undefined) {
                mergedChunks.push({
                    vault, source: chunk.source, meta: chunk.meta,
                    text: chunk.text, hash: chunk.hash, embedding,
                });
            }
        }
    }

    if (mergedChunks.length > 0) {
        // Sem `sources`, `isVaultStale` permanece true para retentar o que falhou depois.
        saveIndex(vault, mergedChunks, EMBEDDING_MODEL);
    }

    return {
        vault,
        fileCount: files.length,
        chunkCount: mergedChunks.length,
        computed: computedCount,
        reused: pending.length - toCompute.length,
        failures,
        elapsedSeconds: (Date.now() - startedAt) / 1000,
    };
}
