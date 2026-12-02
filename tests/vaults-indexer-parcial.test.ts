import assert from "node:assert/strict";
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";

import { buildVaultIndex, isVaultStale } from "../src/indexer.js";
import { loadIndex } from "../src/store.js";
import type { VaultConfig } from "../src/vaults.js";

const REPO_ROOT = resolve(import.meta.dirname, "..");
const VAULTS_DATA_DIR = join(REPO_ROOT, "data", "vaults");

function readBody(req: import("node:http").IncomingMessage): Promise<string> {
    return new Promise((resolvePromise, reject) => {
        let data = "";
        req.on("data", (chunk: Buffer) => {
            data += chunk.toString("utf-8");
        });
        req.on("end", () => resolvePromise(data));
        req.on("error", reject);
    });
}

async function startControlledOllama(
    shouldFail: (prompt: string) => boolean,
): Promise<{ server: Server; url: string }> {
    const server = createServer(async (req, res) => {
        if (req.url === "/api/embeddings") {
            const raw = await readBody(req);
            const parsed = JSON.parse(raw) as { prompt?: string };
            const prompt = parsed.prompt ?? "";

            if (shouldFail(prompt)) {
                res.statusCode = 500;
                res.setHeader("Content-Type", "application/json");
                res.end(JSON.stringify({ error: "falha transitória simulada" }));
                return;
            }

            res.statusCode = 200;
            res.setHeader("Content-Type", "application/json");
            res.end(JSON.stringify({ embedding: [0.25, 0.5, 0.75] }));
            return;
        }

        res.statusCode = 404;
        res.end("{}");
    });

    await new Promise<void>((resolvePromise) => {
        server.listen(0, "127.0.0.1", () => resolvePromise());
    });
    const addr = server.address();
    assert.ok(addr !== null && typeof addr === "object");
    return { server, url: `http://127.0.0.1:${addr.port}` };
}

async function closeServer(server: Server): Promise<void> {
    server.closeAllConnections();
    await new Promise<void>((resolvePromise, reject) => {
        server.close((err) => (err ? reject(err) : resolvePromise()));
    });
}

describe("indexer: proteção contra índice parcial em falhas transitórias", () => {
    let tempRoot: string;
    let vaultName: string;
    let prevOllamaHost: string | undefined;

    beforeEach(() => {
        prevOllamaHost = process.env["OLLAMA_HOST"];
        tempRoot = mkdtempSync(join(tmpdir(), "brain-indexer-partial-"));
        vaultName = `test-partial-${process.pid}-${Date.now().toString(36)}`;
    });

    afterEach(() => {
        if (prevOllamaHost === undefined) {
            delete process.env["OLLAMA_HOST"];
        } else {
            process.env["OLLAMA_HOST"] = prevOllamaHost;
        }
        rmSync(join(VAULTS_DATA_DIR, `${vaultName}.json`), { force: true });
        rmSync(tempRoot, { recursive: true, force: true });
    });

    it("mantém os trechos anteriores das notas cujo embedding falhar no meio da reindexação", async () => {
        const notaA = join(tempRoot, "nota-a.md");
        const notaB = join(tempRoot, "nota-b.md");
        const notaC = join(tempRoot, "nota-c.md");

        writeFileSync(notaA, "# Nota A\n\nVersão original da nota A sobre arquitetura.\n", "utf-8");
        writeFileSync(notaB, "# Nota B\n\nVersão original da nota B sobre banco de dados.\n", "utf-8");
        writeFileSync(notaC, "# Nota C\n\nVersão original da nota C sobre autenticação.\n", "utf-8");

        const config: VaultConfig = { sources: [tempRoot] };

        let failFilter: (prompt: string) => boolean = () => false;
        const stub = await startControlledOllama((prompt) => failFilter(prompt));
        process.env["OLLAMA_HOST"] = stub.url;

        try {
            // 1) Indexação inicial completa: todas as 3 notas entram no índice
            const initial = await buildVaultIndex(vaultName, config);
            assert.equal(initial.failures.length, 0);
            assert.equal(initial.chunkCount, 3);
            assert.equal(isVaultStale(vaultName, config), false);

            // 2) Edita nota A e nota B; Ollama falha somente para nota B
            const futureTime = new Date(Date.now() + 5_000);
            writeFileSync(notaA, "# Nota A\n\nVersão ATUALIZADA da nota A sobre arquitetura.\n", "utf-8");
            writeFileSync(notaB, "# Nota B\n\nVersão ATUALIZADA da nota B que vai falhar no embed.\n", "utf-8");
            utimesSync(notaA, futureTime, futureTime);
            utimesSync(notaB, futureTime, futureTime);

            failFilter = (prompt) => prompt.includes("nota-b.md");
            const partial = await buildVaultIndex(vaultName, config);

            assert.equal(partial.failures.length, 1);
            assert.match(partial.failures[0] ?? "", /nota-b\.md/);

            const afterPartial = loadIndex(vaultName);
            assert.ok(afterPartial !== null);
            const sourcesAfterPartial = afterPartial.chunks.map((c) => c.source).sort();
            assert.deepEqual(
                sourcesAfterPartial,
                ["nota-a.md", "nota-b.md", "nota-c.md"],
                "nota-b.md não pode sumir do índice após falha transitória",
            );

            const chunkA = afterPartial.chunks.find((c) => c.source === "nota-a.md");
            const chunkB = afterPartial.chunks.find((c) => c.source === "nota-b.md");
            assert.ok(chunkA?.text.includes("Versão ATUALIZADA da nota A"));
            assert.ok(
                chunkB?.text.includes("Versão original da nota B"),
                "nota-b.md deve preservar o trecho anterior quando o novo embedding falhar",
            );

            // Como houve falha, o vault deve continuar stale para retentar depois
            assert.equal(isVaultStale(vaultName, config), true);

            // 3) Falha total em outra edição: índice anterior continua preservado
            const laterTime = new Date(Date.now() + 10_000);
            writeFileSync(notaC, "# Nota C\n\nVersão ATUALIZADA da nota C com Ollama fora.\n", "utf-8");
            utimesSync(notaC, laterTime, laterTime);

            failFilter = () => true;
            const totalFail = await buildVaultIndex(vaultName, config);
            assert.equal(totalFail.computed, 0);
            assert.ok(totalFail.failures.length >= 2);

            const afterTotalFail = loadIndex(vaultName);
            assert.ok(afterTotalFail !== null);
            assert.deepEqual(
                afterTotalFail.chunks.map((c) => c.source).sort(),
                ["nota-a.md", "nota-b.md", "nota-c.md"],
            );

            // 4) Ollama se recupera: nota A reaproveitada do cache, B e C atualizadas
            failFilter = () => false;
            const recovered = await buildVaultIndex(vaultName, config);
            assert.equal(recovered.failures.length, 0);
            assert.equal(recovered.chunkCount, 3);
            assert.equal(recovered.reused, 1);
            assert.equal(recovered.computed, 2);
            assert.equal(isVaultStale(vaultName, config), false);

            const finalIndex = loadIndex(vaultName);
            assert.ok(finalIndex !== null);
            assert.ok(
                finalIndex.chunks
                    .find((c) => c.source === "nota-b.md")
                    ?.text.includes("Versão ATUALIZADA da nota B"),
            );
            assert.ok(
                finalIndex.chunks
                    .find((c) => c.source === "nota-c.md")
                    ?.text.includes("Versão ATUALIZADA da nota C"),
            );
        } finally {
            await closeServer(stub.server);
        }
    });

    it("não grava índice vazio quando todas as chamadas falham na primeira indexação", async () => {
        writeFileSync(join(tempRoot, "unica.md"), "# Única\n\nConteúdo de teste.\n", "utf-8");
        const config: VaultConfig = { sources: [tempRoot] };

        const stub = await startControlledOllama(() => true);
        process.env["OLLAMA_HOST"] = stub.url;

        try {
            const result = await buildVaultIndex(vaultName, config);
            assert.equal(result.failures.length, 1);
            assert.equal(result.chunkCount, 0);
            assert.equal(loadIndex(vaultName), null);
        } finally {
            await closeServer(stub.server);
        }
    });
});
