import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";

import { initVault } from "../src/vault/init.js";
import { projectDir } from "../src/vault/paths.js";
import { getProject } from "../src/vault/projects.js";

const REPO_ROOT = resolve(import.meta.dirname, "..");
const MIGRAR_SCRIPT = join(REPO_ROOT, "scripts", "migrar.ts");

function runMigrar(
    args: string[],
    env: NodeJS.ProcessEnv,
): { status: number | null; stdout: string; stderr: string } {
    const result = spawnSync(process.execPath, ["--import", "tsx", MIGRAR_SCRIPT, ...args], {
        cwd: REPO_ROOT,
        env,
        encoding: "utf-8",
    });
    return {
        status: result.status,
        stdout: result.stdout ?? "",
        stderr: result.stderr ?? "",
    };
}

describe("script de migração scripts/migrar.ts", () => {
    let tempRoot: string;
    let vaultDir: string;
    let prevBrainHome: string | undefined;
    let env: NodeJS.ProcessEnv;

    beforeEach(() => {
        prevBrainHome = process.env["BRAIN_HOME"];
        tempRoot = mkdtempSync(join(tmpdir(), "brain-migrar-test-"));
        vaultDir = join(tempRoot, "vault");
        process.env["BRAIN_HOME"] = vaultDir;
        env = { ...process.env, BRAIN_HOME: vaultDir };
        initVault();
    });

    afterEach(() => {
        if (prevBrainHome === undefined) {
            delete process.env["BRAIN_HOME"];
        } else {
            process.env["BRAIN_HOME"] = prevBrainHome;
        }
        rmSync(tempRoot, { recursive: true, force: true });
    });

    it("modo simulação não altera o vault; --aplicar migra projetos e notas e é idempotente na segunda execução", () => {
        const commitCount = (): number =>
            Number.parseInt(
                execFileSync("git", ["rev-list", "--count", "HEAD"], {
                    cwd: vaultDir,
                    encoding: "utf-8",
                }).trim(),
                10,
            );

        const commitsBefore = commitCount();

        // 1) Modo padrão (simulação): só mostra o que faria, nada muda
        const dryRun = runMigrar([], env);
        assert.equal(dryRun.status, 0, dryRun.stderr);
        assert.match(dryRun.stdout, /SIMULAÇÃO/);
        assert.match(dryRun.stdout, /dev-second-brain/);
        assert.match(dryRun.stdout, /grupo03/);
        assert.equal(getProject("dev-second-brain"), null);
        assert.equal(getProject("grupo03"), null);
        assert.equal(commitCount(), commitsBefore);

        // 2) Primeira aplicação: cria projetos, copia notas preservando frontmatter e faz commit
        const firstApply = runMigrar(["--aplicar"], env);
        assert.equal(firstApply.status, 0, firstApply.stderr);
        assert.match(firstApply.stdout, /APLICADO/);

        const dsb = getProject("dev-second-brain");
        assert.ok(dsb !== null);
        assert.equal(dsb.repo, "/home/heitor/Projects/dev-second-brain");
        assert.deepEqual(dsb.fontes, ["/home/heitor/Projects/dev-second-brain/docs"]);

        const g3 = getProject("grupo03");
        assert.ok(g3 !== null);
        assert.equal(g3.repo, "/home/heitor/Projects/2026.1-Grupo03");
        assert.deepEqual(g3.fontes, ["/home/heitor/Projects/2026.1-Grupo03"]);

        // taskflow NÃO migra
        assert.equal(getProject("taskflow"), null);

        // As 7 notas de notes/dev-second-brain foram copiadas com conteúdo/frontmatter idêntico
        const srcDsbDir = join(REPO_ROOT, "notes", "dev-second-brain");
        const srcFiles = readdirSync(srcDsbDir).filter((name) => name.endsWith(".md")).sort();
        assert.equal(srcFiles.length, 7);

        const destDsbDir = join(projectDir("dev-second-brain"), "decisoes");
        const destFiles = readdirSync(destDsbDir).filter((name) => name.endsWith(".md")).sort();
        assert.deepEqual(destFiles, srcFiles);

        for (const filename of srcFiles) {
            const original = readFileSync(join(srcDsbDir, filename), "utf-8");
            const copied = readFileSync(join(destDsbDir, filename), "utf-8");
            assert.equal(copied, original, `conteúdo/frontmatter divergiu em ${filename}`);
            assert.equal(existsSync(join(srcDsbDir, filename)), true, "original não pode ser apagado");
        }

        const commitsAfterFirst = commitCount();
        assert.equal(commitsAfterFirst, commitsBefore + 1);

        // Edita uma nota migrada para confirmar que a segunda aplicação não sobrescreve
        const sampleFile = join(destDsbDir, srcFiles[0]!);
        const editedMarker = "\n<!-- editado-no-vault -->\n";
        writeFileSync(sampleFile, `${readFileSync(sampleFile, "utf-8")}${editedMarker}`, "utf-8");
        execFileSync("git", ["add", "-A"], { cwd: vaultDir });
        execFileSync(
            "git",
            ["-c", "commit.gpgsign=false", "-c", "user.name=brain", "-c", "user.email=brain@local", "commit", "-m", "teste: edição manual"],
            { cwd: vaultDir },
        );
        const commitsBeforeSecond = commitCount();

        // 3) Segunda aplicação: idempotente — não altera nada nem cria commit
        const secondApply = runMigrar(["--aplicar"], env);
        assert.equal(secondApply.status, 0, secondApply.stderr);
        assert.match(secondApply.stdout, /nenhum commit novo/i);
        assert.equal(commitCount(), commitsBeforeSecond);
        assert.ok(readFileSync(sampleFile, "utf-8").endsWith(editedMarker));

        const gitLog = execFileSync("git", ["log", "--format=%s%n%b"], {
            cwd: vaultDir,
            encoding: "utf-8",
        });
        assert.doesNotMatch(gitLog, /Co-Authored-By/i);
    });
});
