import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";

import { EMBEDDING_MODEL } from "../src/embed.js";
import { findNearestNotes } from "../src/revisao-similares.js";
import { buildLexicalIndex } from "../src/lexical.js";
import { buildNoteIndex, extractLinks } from "../src/links.js";
import { getSearchable, saveIndex, type IndexedChunk, type Searchable } from "../src/store.js";
import { initVault } from "../src/vault/init.js";
import { addProject } from "../src/vault/projects.js";

const REPO_ROOT = resolve(import.meta.dirname, "..");
const BIN_BRAIN = join(REPO_ROOT, "bin", "brain");
const VAULTS_DATA_DIR = join(REPO_ROOT, "data", "vaults");
// Slug único por processo: o índice vive em <repo>/data/vaults e não no BRAIN_HOME.
const SLUG = `revisao-sim-${process.pid}`;

function chunk(source: string, corpo: string): IndexedChunk {
    return {
        vault: SLUG,
        source,
        meta: {},
        text: `Fonte: ${source}\n${corpo}`,
        hash: source,
        embedding: [0.1, 0.2, 0.3],
    };
}

function memoria(chunks: IndexedChunk[]): Searchable {
    return {
        chunks,
        lexical: buildLexicalIndex(chunks.map((c) => c.text)),
        links: chunks.map((c) => extractLinks(c.text)),
        noteIndex: buildNoteIndex(chunks.map((c) => c.source)),
    };
}

describe("revisao-similares (lógica extraída do review_decisions)", () => {
    const prevHost = process.env["OLLAMA_HOST"];
    const prevTimeout = process.env["OLLAMA_TIMEOUT_MS"];
    const prevBrainHome = process.env["BRAIN_HOME"];
    let tempRoot: string;

    beforeEach(() => {
        tempRoot = mkdtempSync(join(tmpdir(), "brain-revisao-sim-"));
        process.env["BRAIN_HOME"] = join(tempRoot, "vault");
        process.env["OLLAMA_HOST"] = "http://127.0.0.1:1";
        process.env["OLLAMA_TIMEOUT_MS"] = "500";
    });

    afterEach(() => {
        for (const [chave, valor] of [
            ["OLLAMA_HOST", prevHost],
            ["OLLAMA_TIMEOUT_MS", prevTimeout],
            ["BRAIN_HOME", prevBrainHome],
        ] as const) {
            if (valor === undefined) {
                delete process.env[chave];
            } else {
                process.env[chave] = valor;
            }
        }
        rmSync(join(VAULTS_DATA_DIR, `${SLUG}.json`), { force: true });
        rmSync(tempRoot, { recursive: true, force: true });
    });

    it("com o Ollama fora do ar cai para palavra-chave, sem lançar, e dedupe por nota", async () => {
        const searchable = memoria([
            chunk("decisoes/usar-redis.md", "# Usar Redis para cache de sessão\n\nTTL nativo."),
            chunk("decisoes/usar-redis.md", "## Alternativas\n\nMemcached para cache de sessão foi descartado."),
            chunk("decisoes/outra.md", "# Banco principal\n\nPostgres."),
        ]);

        const r = await findNearestNotes(searchable, ["cache de sessão com Redis"]);

        assert.equal(r.lexicalFallback, true);
        assert.equal(r.neighbours.length, 1);
        const fontes = (r.neighbours[0] ?? []).map((h) => h.source);
        assert.equal(fontes[0], "decisoes/usar-redis.md");
        assert.equal(new Set(fontes).size, fontes.length, "uma entrada por nota");
        assert.ok(fontes.length <= 2);
    });

    it("sem nenhum termo em comum devolve vizinhos vazios", async () => {
        const searchable = memoria([chunk("decisoes/outra.md", "# Banco principal\n\nPostgres.")]);
        const r = await findNearestNotes(searchable, ["xyzzy quux"]);
        assert.equal(r.lexicalFallback, true);
        assert.deepEqual(r.neighbours, [[]]);
    });

    it("propor anota 'parecida com: <nota>' sem descartar a proposta, com busca semântica indisponível", () => {
        const vaultDir = process.env["BRAIN_HOME"] as string;
        const repoDir = join(tempRoot, "repo");
        mkdirSync(repoDir, { recursive: true });
        initVault();
        addProject({ slug: SLUG, repo: repoDir });

        saveIndex(SLUG, [
            chunk("decisoes/usar-redis.md", "# Usar Redis para cache de sessão\n\nTTL nativo e latência baixa."),
        ], EMBEDDING_MODEL);
        assert.equal(getSearchable(SLUG).chunks.length, 1);

        const env = { ...process.env, BRAIN_HOME: vaultDir, OLLAMA_HOST: "http://127.0.0.1:1", OLLAMA_TIMEOUT_MS: "500" };
        const r = spawnSync(BIN_BRAIN, ["revisar", "propor", SLUG], {
            cwd: REPO_ROOT,
            env,
            encoding: "utf-8",
            input: JSON.stringify([
                { tipo: "decisao", titulo: "Usar Redis para cache de sessão", conteudo: "c", porque: "TTL" },
                { tipo: "decisao", titulo: "Adotar monorepo com pnpm", conteudo: "c", porque: "p" },
            ]),
        });
        assert.equal(r.status, 0, r.stderr);

        const texto = readFileSync(join(vaultDir, "revisao-pendente.md"), "utf-8");
        assert.match(texto, /^- \[ \] decisão: Usar Redis para cache de sessão — TTL \(parecida com: decisoes\/usar-redis\.md\) <!-- id:[0-9a-f]{8} -->$/m);
        assert.match(texto, /^- \[ \] decisão: Adotar monorepo com pnpm — p <!-- id:[0-9a-f]{8} -->$/m);
    });
});
