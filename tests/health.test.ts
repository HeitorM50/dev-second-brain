import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, it } from "node:test";

import { healthFile, readHealth, recordHealth } from "../src/health.js";

describe("health snapshot em BRAIN_HOME/.brain/saude.json", () => {
    const originalBrainHome = process.env["BRAIN_HOME"];
    const tempDirs: string[] = [];

    function createTempHome(): string {
        const dir = mkdtempSync(join(tmpdir(), "dev-second-brain-health-"));
        tempDirs.push(dir);
        process.env["BRAIN_HOME"] = dir;
        return dir;
    }

    afterEach(() => {
        if (originalBrainHome === undefined) {
            delete process.env["BRAIN_HOME"];
        } else {
            process.env["BRAIN_HOME"] = originalBrainHome;
        }
        while (tempDirs.length > 0) {
            const dir = tempDirs.pop();
            if (dir !== undefined) {
                rmSync(dir, { recursive: true, force: true });
            }
        }
    });

    it("grava, cria pasta .brain e mescla múltiplos componentes sem sobrescrever outros", () => {
        const home = createTempHome();
        assert.equal(healthFile(), join(home, ".brain", "saude.json"));
        assert.deepEqual(readHealth(), {});

        recordHealth("ollama", false, "conexão recusada");
        recordHealth("reindex", true, "taskflow: 42 trechos");

        const first = readHealth();
        assert.equal(first["ollama"]?.ok, false);
        assert.equal(first["ollama"]?.detail, "conexão recusada");
        assert.ok(!Number.isNaN(Date.parse(first["ollama"]?.at ?? "")));

        assert.equal(first["reindex"]?.ok, true);
        assert.equal(first["reindex"]?.detail, "taskflow: 42 trechos");
        assert.ok(!Number.isNaN(Date.parse(first["reindex"]?.at ?? "")));

        // Atualiza só ollama e preserva reindex.
        recordHealth("ollama", true, "bge-m3");
        const second = readHealth();
        assert.equal(second["ollama"]?.ok, true);
        assert.equal(second["ollama"]?.detail, "bge-m3");
        assert.equal(second["reindex"]?.ok, true);
        assert.equal(second["reindex"]?.detail, "taskflow: 42 trechos");
    });

    it("readHealth devolve {} se o arquivo estiver corrompido", () => {
        const home = createTempHome();
        recordHealth("ollama", true);
        writeFileSync(join(home, ".brain", "saude.json"), "{ json quebrado", "utf-8");

        assert.deepEqual(readHealth(), {});
    });

    it("recordHealth nunca lança quando não consegue escrever em disco", () => {
        const home = createTempHome();
        // Cria um arquivo comum no lugar da pasta `.brain` para forçar erro de escrita.
        writeFileSync(join(home, ".brain"), "bloqueio", "utf-8");

        const errors: unknown[] = [];
        const originalError = console.error;
        console.error = (...args: unknown[]) => {
            errors.push(args);
        };

        try {
            assert.doesNotThrow(() => {
                recordHealth("ollama", false, "erro simulado");
            });
            assert.ok(errors.length >= 1, "falha de escrita deve ir para console.error");
        } finally {
            console.error = originalError;
        }
    });
});

describe("registros de saúde ao mesmo tempo", () => {
    it("nenhum se perde", async () => {
        const raiz = mkdtempSync(join(tmpdir(), "brain-saude-"));
        const brain = resolve(import.meta.dirname, "..", "bin", "brain");
        try {
            await Promise.all(Array.from({ length: 6 }, (_, i) => new Promise((r) =>
                spawn(brain, ["saude", "registrar", `job-${i}`, "ok"], { stdio: "ignore", env: { ...process.env, BRAIN_HOME: raiz } }).on("exit", r))));
            const saude = JSON.parse(readFileSync(join(raiz, ".brain", "saude.json"), "utf-8")) as object;
            assert.equal(Object.keys(saude).length, 6);
        } finally {
            rmSync(raiz, { recursive: true, force: true });
        }
    });
});
