import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";

import { commitVault } from "../src/vault/git.js";
import { initVault } from "../src/vault/init.js";

const SCRIPT = resolve(import.meta.dirname, "..", "scripts", "backup-vault.sh");
const temRclone = spawnSync("rclone", ["version"]).status === 0;
let raiz: string;
let vault: string;
let destino: string;

// Pasta local no lugar do Dropbox: o rclone trata as duas do mesmo jeito.
const rodar = () => spawnSync("bash", [SCRIPT], {
    encoding: "utf-8", env: { ...process.env, BRAIN_HOME: vault, BRAIN_BACKUP_REMOTE: destino },
});
const saude = (): { ok: boolean; detail?: string } =>
    (JSON.parse(readFileSync(join(vault, ".brain", "saude.json"), "utf-8")) as Record<string, { ok: boolean; detail?: string }>)["backup"]!;

beforeEach(() => {
    raiz = mkdtempSync(join(tmpdir(), "brain-backup-"));
    vault = join(raiz, "vault"); destino = join(raiz, "dropbox");
    mkdirSync(destino);
    process.env["BRAIN_HOME"] = vault;
    initVault();
    writeFileSync(join(vault, "nota.md"), "versão 1\n"); commitVault("um");
    writeFileSync(join(vault, "nota.md"), "versão 2\n"); commitVault("dois");
    writeFileSync(join(vault, ".brain", "caixa.json"), "{\"a\":1}");
    mkdirSync(join(vault, ".brain", "import"));
    writeFileSync(join(vault, ".brain", "import", "conversa.json"), "privado");
});

afterEach(() => {
    delete process.env["BRAIN_HOME"];
    rmSync(raiz, { recursive: true, force: true });
});

describe("git morto no meio", () => {
    it("trava abandonada não impede o commit; trava recente é respeitada", () => {
        const trava = join(vault, ".git", "index.lock");
        writeFileSync(trava, ""); writeFileSync(join(vault, "nota.md"), "versão 3\n");
        assert.throws(() => commitVault("três"));
        assert.ok(existsSync(trava), "pode ser um git rodando");
        utimesSync(trava, new Date(0), new Date(0));
        assert.equal(commitVault("três"), true);
        assert.equal(existsSync(trava), false);
    });
});

describe("backup do vault", { skip: temRclone ? false : "sem rclone" }, () => {
    it("a cópia restaurada traz o histórico e o estado, sem as conversas", () => {
        const r = rodar();
        assert.equal(r.status, 0, r.stderr);
        const [nome = ""] = readdirSync(destino);
        const volta = join(raiz, "volta"); mkdirSync(volta);
        execFileSync("tar", ["-C", volta, "-xf", join(destino, nome)]);
        execFileSync("git", ["clone", "-q", join(volta, "vault.bundle"), join(volta, "v")]);
        assert.equal(readFileSync(join(volta, "v", "nota.md"), "utf-8"), "versão 2\n");
        assert.equal(execFileSync("git", ["-C", join(volta, "v"), "show", "HEAD~1:nota.md"], { encoding: "utf-8" }), "versão 1\n");
        assert.equal(readFileSync(join(volta, "estado", "caixa.json"), "utf-8"), "{\"a\":1}");
        assert.equal(existsSync(join(volta, "estado", "import")), false);
        assert.equal(saude().ok, true);
    });

    it("guarda 7 cópias e não toca em arquivo que não é dele", () => {
        for (let d = 1; d <= 9; d++) writeFileSync(join(destino, `second-brain-2020-01-0${d}.tar`), "x");
        writeFileSync(join(destino, "foto.tar"), "x");
        assert.equal(rodar().status, 0);
        const nomes = readdirSync(destino).sort();
        assert.equal(nomes.filter((n) => n.startsWith("second-brain-")).length, 7);
        assert.equal(nomes.includes("second-brain-2020-01-03.tar"), false);
        assert.equal(nomes.includes("foto.tar"), true);
    });

    it("conversa importada: fica fora do git e, se estiver no histórico, nada é enviado", () => {
        mkdirSync(join(vault, "raw")); writeFileSync(join(vault, "raw", "c.md"), "privado");
        commitVault("importar");
        assert.equal(execFileSync("git", ["-C", vault, "ls-files", "raw"], { encoding: "utf-8" }), "");
        execFileSync("git", ["-C", vault, "add", "-f", "raw"]);
        execFileSync("git", ["-C", vault, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", "commit", "-qm", "antigo"]);
        assert.equal(rodar().status, 1);
        assert.deepEqual(readdirSync(destino), []);
        assert.equal(saude().ok, false);
        assert.match(saude().detail ?? "", /raw\//);
    });

    it("interrompido no envio é falha, não sucesso", async () => {
        const bin = join(raiz, "bin"); mkdirSync(bin);
        writeFileSync(join(bin, "rclone"), `#!/bin/sh\ncase $1 in copyto) touch "${raiz}/enviando"; exec sleep 30;; esac\n`);
        chmodSync(join(bin, "rclone"), 0o755);
        const p = spawn("bash", [SCRIPT], { detached: true, stdio: "ignore", env: { ...process.env, BRAIN_HOME: vault, BRAIN_BACKUP_REMOTE: destino, PATH: `${bin}:${process.env["PATH"]}` } });
        const fim = new Promise((r) => p.on("exit", r));
        for (let i = 0; i < 200 && !existsSync(join(raiz, "enviando")); i++) await new Promise((r) => setTimeout(r, 50));
        process.kill(-(p.pid ?? 0), "SIGTERM");
        await fim;
        assert.equal(saude().ok, false);
        assert.match(saude().detail ?? "", /enviar.*interrompido/);
    });

    it("primeira vez, sem a pasta de destino; e cópia encolhida não apaga as antigas", () => {
        rmSync(destino, { recursive: true });
        assert.equal(rodar().status, 0);
        for (let d = 1; d <= 9; d++) writeFileSync(join(destino, `second-brain-2020-01-0${d}.tar`), Buffer.alloc(1_000_000));
        assert.equal(rodar().status, 1);
        assert.equal(readdirSync(destino).length, 10);
        assert.match(saude().detail ?? "", /menos da metade/);
    });

    it("Dropbox fora do ar vira falha na Saúde", () => {
        destino = "remoto-que-nao-existe:pasta";
        assert.notEqual(rodar().status, 0);
        assert.match(saude().detail ?? "", /enviar/);
    });
});
