import { withLockSync } from "./lock.js";
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { garantirLinksDeProjeto } from "./links-projeto.js";
import { brainHome } from "./paths.js";

function runGit(args: string[], cwd: string): string {
    return execFileSync("git", args, {
        cwd,
        encoding: "utf-8",
        stdio: ["ignore", "pipe", "pipe"],
    });
}

function hasGitConfig(key: string, cwd: string): boolean {
    try {
        const value = runGit(["config", "--get", key], cwd).trim();
        return value.length > 0;
    } catch {
        return false;
    }
}

/** Inicializa o repositório git local do vault (se necessário) e garante `.brain/` no `.gitignore`. */
export function ensureVaultRepo(): void {
    const home = brainHome();
    mkdirSync(home, { recursive: true });

    if (!existsSync(join(home, ".git"))) {
        runGit(["init"], home);
    }

    const gitignorePath = join(home, ".gitignore");
    if (!existsSync(gitignorePath)) {
        writeFileSync(gitignorePath, ".brain/\n", "utf-8");
        return;
    }

    const content = readFileSync(gitignorePath, "utf-8");
    const hasEntry = content
        .split(/\r?\n/)
        .some((line) => line.trim() === ".brain/" || line.trim() === ".brain");

    if (!hasEntry) {
        const prefix = content.length === 0 || content.endsWith("\n") ? "" : "\n";
        appendFileSync(gitignorePath, `${prefix}.brain/\n`, "utf-8");
    }
}

/**
 * Faz `git add -A` e `git commit` dentro do vault.
 * Devolve `false` se nada mudou; nunca lança erro por "nothing to commit".
 */
/**
 * Serializada pela trava "vault-git": commits de projetos diferentes ao mesmo tempo colidiriam
 * no .git/index.lock do vault.
 */
export function commitVault(message: string): boolean {
    return withLockSync("vault-git", () => commitVaultSemTrava(message));
}

function commitVaultSemTrava(message: string): boolean {
    const cleanMessage = message.trim();
    if (cleanMessage.length === 0) {
        throw new Error("Mensagem de commit do vault não pode ser vazia.");
    }

    ensureVaultRepo();
    const home = brainHome();

    // Toda nota de projeto ganha link para o hub antes de entrar no commit (ver
    // links-projeto.ts). Falhar aqui nunca pode impedir o commit da escrita real.
    try {
        garantirLinksDeProjeto();
    } catch {
        // segue sem os links; a próxima escrita tenta de novo
    }

    runGit(["add", "-A"], home);
    const status = runGit(["status", "--porcelain"], home).trim();
    if (status.length === 0) {
        return false;
    }

    const commitArgs: string[] = ["-c", "commit.gpgsign=false"];
    if (!hasGitConfig("user.name", home)) {
        commitArgs.push("-c", "user.name=brain");
    }
    if (!hasGitConfig("user.email", home)) {
        commitArgs.push("-c", "user.email=brain@local");
    }
    commitArgs.push("commit", "-m", cleanMessage);

    try {
        runGit(commitArgs, home);
        return true;
    } catch (error) {
        const err = error as { stdout?: string; stderr?: string };
        const combined = `${err.stdout ?? ""}\n${err.stderr ?? ""}`.toLowerCase();
        if (combined.includes("nothing to commit")) {
            return false;
        }
        throw error;
    }
}
