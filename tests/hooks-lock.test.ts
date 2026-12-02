import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { lockDir, withLock } from "../src/vault/lock.js";

function dormir(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

describe("withLock", () => {
    let tempRoot: string;
    let prevBrainHome: string | undefined;

    beforeEach(() => {
        tempRoot = mkdtempSync(join(tmpdir(), "brain-lock-test-"));
        prevBrainHome = process.env["BRAIN_HOME"];
        process.env["BRAIN_HOME"] = join(tempRoot, "vault");
    });

    afterEach(() => {
        if (prevBrainHome === undefined) {
            delete process.env["BRAIN_HOME"];
        } else {
            process.env["BRAIN_HOME"] = prevBrainHome;
        }
        rmSync(tempRoot, { recursive: true, force: true });
    });

    it("devolve o resultado de fn (síncrona ou assíncrona) e libera a trava", async () => {
        assert.equal(await withLock("teste", () => 1), 1);
        assert.equal(await withLock("teste", async () => 2), 2);
        assert.equal(existsSync(lockDir("teste")), false);
    });

    it("libera a trava mesmo quando fn lança", async () => {
        await assert.rejects(
            withLock("teste", () => {
                throw new Error("falhou");
            }),
            /falhou/,
        );
        assert.equal(existsSync(lockDir("teste")), false);
        assert.equal(await withLock("teste", () => "de novo"), "de novo");
    });

    it("executa seções com o mesmo nome uma de cada vez, em ordem de chegada", async () => {
        const eventos: string[] = [];
        const tarefa = (id: string) =>
            withLock("fila", async () => {
                eventos.push(`entra-${id}`);
                await dormir(150);
                eventos.push(`sai-${id}`);
            });

        const a = tarefa("a");
        await dormir(20);
        const b = tarefa("b");
        await Promise.all([a, b]);

        assert.deepEqual(eventos, ["entra-a", "sai-a", "entra-b", "sai-b"]);
    });

    it("nomes diferentes não se bloqueiam", async () => {
        let dentroDeB = false;
        await withLock("a", async () => {
            await withLock("b", () => {
                dentroDeB = true;
            }, { timeoutMs: 200 });
        });
        assert.equal(dentroDeB, true);
    });

    it("desiste com erro ao estourar timeoutMs e não toma a trava de quem a segura", async () => {
        await withLock("ocupada", async () => {
            await assert.rejects(
                withLock("ocupada", () => "nunca", { timeoutMs: 150 }),
                /Tempo esgotado/,
            );
            assert.equal(existsSync(lockDir("ocupada")), true, "a trava do dono continua intacta");
        });
    });

    it("toma uma trava abandonada há mais de staleMs", async () => {
        const dir = lockDir("abandonada");
        mkdirSync(dir, { recursive: true });
        const antigo = new Date(Date.now() - 60_000);
        utimesSync(dir, antigo, antigo);

        assert.equal(await withLock("abandonada", () => "ok", { timeoutMs: 500, staleMs: 1_000 }), "ok");
        assert.equal(existsSync(dir), false);
    });

    it("respeita uma trava recente (dentro de staleMs)", async () => {
        mkdirSync(lockDir("recente"), { recursive: true });
        await assert.rejects(
            withLock("recente", () => "nunca", { timeoutMs: 150, staleMs: 60_000 }),
            /Tempo esgotado/,
        );
    });

    it("rejeita nomes que escapariam de .brain/locks", async () => {
        await assert.rejects(withLock("../fora", () => 1), /inválido/);
        await assert.rejects(withLock("A/b", () => 1), /inválido/);
    });
});
