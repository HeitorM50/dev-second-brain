import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";

const REPO_ROOT = resolve(import.meta.dirname, "..");
const BIN_BRAIN = join(REPO_ROOT, "bin", "brain");

function runBrain(
    args: string[],
    options: { cwd?: string; env: NodeJS.ProcessEnv; input?: string; bin?: string },
): { status: number | null; stdout: string; stderr: string } {
    const result = spawnSync(options.bin ?? BIN_BRAIN, args, {
        cwd: options.cwd ?? REPO_ROOT,
        env: options.env,
        input: options.input,
        encoding: "utf-8",
    });
    return {
        status: result.status,
        stdout: result.stdout ?? "",
        stderr: result.stderr ?? "",
    };
}

describe("CLI brain", () => {
    let tempRoot: string;
    let vaultDir: string;
    let env: NodeJS.ProcessEnv;

    beforeEach(() => {
        tempRoot = mkdtempSync(join(tmpdir(), "brain-cli-test-"));
        vaultDir = join(tempRoot, "vault");
        env = { ...process.env, BRAIN_HOME: vaultDir };
    });

    afterEach(() => {
        rmSync(tempRoot, { recursive: true, force: true });
    });

    it("sem comando ou com --help lista comandos dinamicamente e comando desconhecido sai com código 2", () => {
        const noArgs = runBrain([], { env });
        assert.equal(noArgs.status, 0);
        assert.match(noArgs.stdout, /\binit\b/);
        assert.match(noArgs.stdout, /\bprojetos\b/);
        assert.match(noArgs.stdout, /\bestado\b/);
        assert.match(noArgs.stdout, /\blog\b/);

        const help = runBrain(["--help"], { env });
        assert.equal(help.status, 0);
        assert.equal(help.stdout, noArgs.stdout);

        const unknown = runBrain(["nao-existe"], { env });
        assert.equal(unknown.status, 2);
        assert.match(unknown.stderr, /desconhecido/i);
    });

    it("funciona via symlink a partir de qualquer diretório", () => {
        const outsideDir = join(tempRoot, "qualquer-pasta");
        const binLink = join(tempRoot, "brain-symlink");
        mkdirSync(outsideDir, { recursive: true });
        symlinkSync(BIN_BRAIN, binLink);

        const res = runBrain(["init"], { cwd: outsideDir, env, bin: binLink });
        assert.equal(res.status, 0, res.stderr);
        assert.match(res.stdout, /Vault pronto/);
    });

    it("fluxo completo: init idempotente, projetos add/list, estado (dentro/fora/--set) e log", () => {
        const repoDir = join(tempRoot, "projetos-reais", "heitor-docs");
        const subDir = join(repoDir, "src", "mod");
        const outsideDir = join(tempRoot, "fora");
        mkdirSync(subDir, { recursive: true });
        mkdirSync(outsideDir, { recursive: true });

        // init idempotente
        assert.equal(runBrain(["init"], { env }).status, 0);
        assert.equal(runBrain(["init"], { env }).status, 0);

        // projetos add e projetos list
        const addRes = runBrain(
            [
                "projetos",
                "add",
                "heitor-docs",
                "--repo",
                repoDir,
                "--nome",
                "Iniciação científica",
                "--ritmo",
                "semanal",
                "--reuniao",
                "terça",
            ],
            { env },
        );
        assert.equal(addRes.status, 0, addRes.stderr);

        const listRes = runBrain(["projetos"], { env });
        assert.equal(listRes.status, 0, listRes.stderr);
        assert.match(listRes.stdout, /heitor-docs/);
        assert.match(listRes.stdout, /ativo/);
        assert.match(listRes.stdout, /semanal/);
        assert.ok(listRes.stdout.includes(repoDir));

        // estado dentro de subpasta do projeto
        const estadoInside = runBrain(["estado"], { cwd: subDir, env });
        assert.equal(estadoInside.status, 0, estadoInside.stderr);
        assert.match(estadoInside.stdout, /Estado — Iniciação científica/);

        // estado fora de qualquer projeto: sai 0 e stdout vazio
        const estadoOutside = runBrain(["estado"], { cwd: outsideDir, env });
        assert.equal(estadoOutside.status, 0, estadoOutside.stderr);
        assert.equal(estadoOutside.stdout, "");

        // estado --set atualiza estado.md e faz commit
        const novoEstado = "# Estado — Iniciação científica\n\n## Onde parei\n- Teste do --set.\n";
        const setRes = runBrain(["estado", "heitor-docs", "--set"], {
            env,
            input: novoEstado,
        });
        assert.equal(setRes.status, 0, setRes.stderr);
        assert.equal(runBrain(["estado", "heitor-docs"], { env }).stdout, novoEstado);

        // log inferindo slug pela pasta atual
        const logRes = runBrain(["log", "--titulo", "sessão de teste"], {
            cwd: subDir,
            env,
            input: "teste de log\nsegunda linha\n",
        });
        assert.equal(logRes.status, 0, logRes.stderr);
        const logPath = logRes.stdout.trim();
        const logContent = readFileSync(logPath, "utf-8");
        // O commit do vault liga o log ao hub do projeto (links-projeto.ts).
        assert.match(
            logContent,
            /^## \d{2}:\d{2} · sessão de teste\nteste de log\nsegunda linha\n\n\n---\nProjeto: \[\[projetos\/heitor-docs\/projeto\|Iniciação científica\]\]\n$/,
        );

        // git log do vault contém os commits do motor e nenhum trailer de co-autor
        const gitLog = execFileSync("git", ["log", "--format=%s%n%b"], {
            cwd: vaultDir,
            encoding: "utf-8",
        });
        assert.match(gitLog, /vault: inicializa estrutura/);
        assert.match(gitLog, /projeto: adiciona heitor-docs/);
        assert.match(gitLog, /estado\(heitor-docs\): atualiza estado/);
        assert.match(gitLog, /log\(heitor-docs\): sessão de teste/);
        assert.doesNotMatch(gitLog, /Co-Authored-By/i);
    });
});
