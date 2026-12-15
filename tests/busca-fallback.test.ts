import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { afterEach, describe, it } from "node:test";

import { EMBEDDING_MODEL, EmbeddingUnavailableError, embed, embeddingStatus } from "../src/embed.js";
import { buildLexicalIndex } from "../src/lexical.js";
import { buildNoteIndex, extractLinks } from "../src/links.js";
import { lexicalSearch, type IndexedChunk, type Searchable } from "../src/store.js";

function buildMemorySearchable(chunks: IndexedChunk[]): Searchable {
    return {
        chunks,
        lexical: buildLexicalIndex(chunks.map((chunk) => chunk.text)),
        links: chunks.map((chunk) => extractLinks(chunk.text)),
        noteIndex: buildNoteIndex(chunks.map((chunk) => chunk.source)),
    };
}

function makeChunk(overrides: Partial<IndexedChunk> & { source: string; text: string }): IndexedChunk {
    return {
        vault: overrides.vault ?? "taskflow",
        source: overrides.source,
        meta: overrides.meta ?? {},
        text: overrides.text,
        hash: overrides.hash ?? overrides.source,
        embedding: overrides.embedding ?? [0, 0, 0],
    };
}

async function startStubServer(
    handler: (url: string, method: string) => { status: number; body: unknown },
): Promise<{ server: Server; url: string }> {
    const server = createServer((req, res) => {
        const reply = handler(req.url ?? "/", req.method ?? "GET");
        res.statusCode = reply.status;
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify(reply.body));
    });

    await new Promise<void>((resolve) => {
        server.listen(0, "127.0.0.1", () => resolve());
    });

    const address = server.address();
    assert.ok(address !== null && typeof address === "object");
    return { server, url: `http://127.0.0.1:${address.port}` };
}

async function closeServer(server: Server): Promise<void> {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
    });
}

describe("busca lexical de fallback e falhas de embedding", () => {
    const originalOllamaHost = process.env["OLLAMA_HOST"];
    const originalOllamaTimeout = process.env["OLLAMA_TIMEOUT_MS"];

    afterEach(() => {
        if (originalOllamaHost === undefined) {
            delete process.env["OLLAMA_HOST"];
        } else {
            process.env["OLLAMA_HOST"] = originalOllamaHost;
        }
        if (originalOllamaTimeout === undefined) {
            delete process.env["OLLAMA_TIMEOUT_MS"];
        } else {
            process.env["OLLAMA_TIMEOUT_MS"] = originalOllamaTimeout;
        }
    });

    it("lexicalSearch acha o chunk certo num Searchable montado em memória", () => {
        const searchable = buildMemorySearchable([
            makeChunk({
                source: "decisao-banco.md",
                meta: { date: "2026-07-10" },
                text: "Fonte: decisao-banco.md\nEscolhemos PostgreSQL como banco de dados principal pela consistência transacional.",
            }),
            makeChunk({
                source: "decisao-cache.md",
                meta: { date: "2026-08-05" },
                text: "Fonte: decisao-cache.md\nUsamos Redis para cache de sessões e fila de tarefas em memória.",
            }),
            makeChunk({
                source: "decisao-css.md",
                meta: { date: "2026-09-01" },
                text: "Fonte: decisao-css.md\nAdotamos Tailwind para estilização dos componentes da interface.",
            }),
        ]);

        const hits = lexicalSearch(searchable, "qual banco de dados escolhemos?", 3);

        assert.ok(hits.length >= 1, "deveria devolver ao menos um resultado");
        const first = hits[0];
        assert.ok(first !== undefined);
        assert.equal(first.source, "decisao-banco.md");
        assert.ok(first.bm25 > 0);
        assert.equal(first.score, first.bm25);
        assert.equal(first.cosine, 0);
        assert.ok(first.coverage > 0);
    });

    it("lexicalSearch respeita filtros de data since/until e devolve vazio sem termos em comum", () => {
        const searchable = buildMemorySearchable([
            makeChunk({
                source: "antiga.md",
                meta: { date: "2026-06-01" },
                text: "Fonte: antiga.md\nUsamos PostgreSQL como banco de dados inicial.",
            }),
            makeChunk({
                source: "recente.md",
                meta: { date: "2026-09-15" },
                text: "Fonte: recente.md\nMantivemos PostgreSQL como banco de dados na v2.",
            }),
        ]);

        const filtered = lexicalSearch(searchable, "banco de dados PostgreSQL", 5, {
            since: "2026-08-01",
            until: "2026-09-30",
        });
        assert.equal(filtered.length, 1);
        assert.equal(filtered[0]?.source, "recente.md");

        const none = lexicalSearch(searchable, "astrofisica quantica", 5);
        assert.deepEqual(none, []);
    });

    it("embed lança EmbeddingUnavailableError quando OLLAMA_HOST recusa conexão", async () => {
        process.env["OLLAMA_HOST"] = "http://127.0.0.1:1";

        await assert.rejects(
            () => embed("qual banco de dados escolhemos?"),
            (error: unknown) => {
                assert.ok(error instanceof EmbeddingUnavailableError);
                assert.match(error.message, /127\.0\.0\.1:1/);
                return true;
            },
        );

        const status = await embeddingStatus();
        assert.equal(status.ok, false);
        assert.ok(typeof status.reason === "string" && status.reason.length > 0);
    });

    it("embed lança EmbeddingUnavailableError e embeddingStatus detecta modelo ausente ou presente", async () => {
        const missingModel = await startStubServer((url) => {
            if (url === "/api/tags") {
                return { status: 200, body: { models: [{ name: "llama3:latest" }] } };
            }
            return { status: 404, body: { error: `model "${EMBEDDING_MODEL}" not found` } };
        });

        try {
            process.env["OLLAMA_HOST"] = missingModel.url;

            const statusMissing = await embeddingStatus();
            assert.equal(statusMissing.ok, false);
            assert.match(statusMissing.reason ?? "", /bge-m3/);

            await assert.rejects(
                () => embed("teste"),
                (error: unknown) => {
                    assert.ok(error instanceof EmbeddingUnavailableError);
                    assert.match(error.message, /ausente|404/);
                    return true;
                },
            );
        } finally {
            await closeServer(missingModel.server);
        }

        const withModel = await startStubServer((url) => {
            if (url === "/api/tags") {
                return { status: 200, body: { models: [{ name: `${EMBEDDING_MODEL}:latest` }] } };
            }
            return { status: 200, body: { embedding: [0.1, 0.2, 0.3] } };
        });

        try {
            process.env["OLLAMA_HOST"] = withModel.url;

            const statusOk = await embeddingStatus();
            assert.equal(statusOk.ok, true);

            const vector = await embed("teste");
            assert.deepEqual(vector, [0.1, 0.2, 0.3]);
        } finally {
            await closeServer(withModel.server);
        }
    });

    it("embed e embeddingStatus respeitam OLLAMA_TIMEOUT_MS quando o servidor não responde", async () => {
        const hangingServer = createServer((_req, _res) => {
            // Aceita a conexão e nunca envia resposta.
        });

        await new Promise<void>((resolve) => {
            hangingServer.listen(0, "127.0.0.1", () => resolve());
        });

        const address = hangingServer.address();
        assert.ok(address !== null && typeof address === "object");

        try {
            process.env["OLLAMA_HOST"] = `http://127.0.0.1:${address.port}`;
            process.env["OLLAMA_TIMEOUT_MS"] = "80";

            await assert.rejects(
                () => embed("pergunta com servidor travado"),
                (error: unknown) => {
                    assert.ok(error instanceof EmbeddingUnavailableError);
                    assert.match(error.message, /tempo esgotado/i);
                    return true;
                },
            );

            const status = await embeddingStatus();
            assert.equal(status.ok, false);
            assert.match(status.reason ?? "", /tempo esgotado/i);
        } finally {
            await closeServer(hangingServer);
        }
    });

    it("embed respeita o timeoutMs de quem chama (lote usa prazo maior que a busca)", async () => {
        // Servidor lento: responde só depois de 150ms, como um Ollama com fila.
        const slowServer = createServer((_req, res) => {
            setTimeout(() => {
                res.writeHead(200, { "Content-Type": "application/json" });
                res.end(JSON.stringify({ embedding: [0.1, 0.2, 0.3] }));
            }, 150);
        });

        await new Promise<void>((resolve) => {
            slowServer.listen(0, "127.0.0.1", () => resolve());
        });

        const address = slowServer.address();
        assert.ok(address !== null && typeof address === "object");

        try {
            process.env["OLLAMA_HOST"] = `http://127.0.0.1:${address.port}`;
            delete process.env["OLLAMA_TIMEOUT_MS"];

            // Prazo curto demais para a fila: esgota.
            await assert.rejects(
                () => embed("trecho no fim da fila", { timeoutMs: 50 }),
                (error: unknown) => {
                    assert.ok(error instanceof EmbeddingUnavailableError);
                    assert.match(error.message, /tempo esgotado/i);
                    return true;
                },
            );

            // Prazo de lote: espera a fila andar e recebe o vetor.
            const vector = await embed("trecho no fim da fila", { timeoutMs: 1_000 });
            assert.deepEqual(vector, [0.1, 0.2, 0.3]);
        } finally {
            await closeServer(slowServer);
        }
    });

    it("embed e embeddingStatus rejeitam resposta JSON null ou não-objeto com EmbeddingUnavailableError", async () => {
        const nullServer = await startStubServer(() => ({ status: 200, body: null }));

        try {
            process.env["OLLAMA_HOST"] = nullServer.url;

            await assert.rejects(
                () => embed("teste json null"),
                (error: unknown) => {
                    assert.ok(error instanceof EmbeddingUnavailableError);
                    assert.match(error.message, /resposta inválida/i);
                    return true;
                },
            );

            const status = await embeddingStatus();
            assert.equal(status.ok, false);
            assert.match(status.reason ?? "", /resposta inválida/i);
        } finally {
            await closeServer(nullServer.server);
        }

        const primitiveServer = await startStubServer(() => ({ status: 200, body: "nao-e-objeto" }));

        try {
            process.env["OLLAMA_HOST"] = primitiveServer.url;

            await assert.rejects(
                () => embed("teste json primitivo"),
                (error: unknown) => {
                    assert.ok(error instanceof EmbeddingUnavailableError);
                    assert.match(error.message, /resposta inválida/i);
                    return true;
                },
            );

            const status = await embeddingStatus();
            assert.equal(status.ok, false);
            assert.match(status.reason ?? "", /resposta inválida/i);
        } finally {
            await closeServer(primitiveServer.server);
        }
    });
});
