// Prova que renderSection e commitVault não perdem atualizações quando vários processos
// escrevem no vault ao mesmo tempo (achado da revisão cruzada da onda 2).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const repo = resolve(import.meta.dirname, "..");

function rodar(script: string, env: NodeJS.ProcessEnv): Promise<number> {
    return new Promise((ok, falha) => {
        const filho = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], {
            cwd: repo,
            env,
            stdio: ["ignore", "ignore", "inherit"],
        });
        filho.on("error", falha);
        filho.on("exit", (code) => ok(code ?? 1));
    });
}

test("renderSection concorrente entre processos não perde nenhuma seção", async () => {
    const home = mkdtempSync(join(tmpdir(), "brain-lock-"));
    writeFileSync(join(home, "Início.md"), "# Início\n\ntexto à mão\n");
    const env = { ...process.env, BRAIN_HOME: home };
    const n = 6;

    const codigos = await Promise.all(
        Array.from({ length: n }, (_, i) => rodar(
            `import { renderSection } from "${join(repo, "src/vault/painel.ts")}";
             for (let k = 0; k < 10; k++) renderSection("s${i}", "conteúdo ${i} versão " + k);`,
            env,
        )),
    );

    assert.deepEqual(codigos, Array(n).fill(0));
    const painel = readFileSync(join(home, "Início.md"), "utf-8");
    for (let i = 0; i < n; i++) {
        assert.ok(painel.includes(`conteúdo ${i} versão 9`), `seção s${i} perdida`);
    }
    assert.equal(painel.split("texto à mão").length - 1, 1);
});

test("commitVault concorrente entre processos não falha por index.lock", async () => {
    const home = mkdtempSync(join(tmpdir(), "brain-lock-"));
    const env = { ...process.env, BRAIN_HOME: home };
    assert.equal(await rodar(`import { initVault } from "${join(repo, "src/vault/init.ts")}"; initVault();`, env), 0);

    const n = 5;
    const codigos = await Promise.all(
        Array.from({ length: n }, (_, i) => rodar(
            `import { writeFileSync } from "node:fs";
             import { commitVault } from "${join(repo, "src/vault/git.ts")}";
             writeFileSync("${join(home, `nota-${i}.md`)}", "nota ${i}\\n");
             commitVault("teste ${i}");`,
            env,
        )),
    );

    assert.deepEqual(codigos, Array(n).fill(0));
});
