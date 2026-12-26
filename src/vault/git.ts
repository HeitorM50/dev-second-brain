import { LOCK_STALE_PADRAO_MS, withLockSync } from "./lock.js";
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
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

/**
 * `.brain/` é estado de máquina; `.tmp` são gravações em andamento, que somem num instante; `raw/`
 * são conversas importadas, que não saem da máquina, e o backup envia o histórico do git.
 */
const IGNORADOS = [".brain/", "*.tmp", "raw/"];
const TENTATIVAS_ADD = 4;

/** Inicializa o repositório git local do vault (se necessário) e completa o `.gitignore`. */
export function ensureVaultRepo(): void {
    const home = brainHome();
    mkdirSync(home, { recursive: true });

    if (!existsSync(join(home, ".git"))) {
        runGit(["init"], home);
    }

    const gitignorePath = join(home, ".gitignore");
    const content = existsSync(gitignorePath) ? readFileSync(gitignorePath, "utf-8") : "";
    const linhas = new Set(content.split(/\r?\n/).map((l) => (l.trim() === ".brain" ? ".brain/" : l.trim())));
    const faltam = IGNORADOS.filter((regra) => !linhas.has(regra));
    if (faltam.length > 0) {
        const prefix = content.length === 0 || content.endsWith("\n") ? "" : "\n";
        appendFileSync(gitignorePath, `${prefix}${faltam.join("\n")}\n`, "utf-8");
    }
}

/**
 * Um git morto no meio (falta de memória, queda de energia) deixa `.git/index.lock`, e todo commit
 * seguinte falha até alguém apagar. Aqui um commit leva menos de um segundo: 10 minutos é abandono.
 */
function removerTravaMorta(home: string): void {
    const trava = join(home, ".git", "index.lock");
    try {
        if (Date.now() - statSync(trava).mtimeMs > LOCK_STALE_PADRAO_MS) {
            rmSync(trava, { force: true });
        }
    } catch {
        // não existe: é o normal
    }
}

/**
 * O Obsidian, o rclone e outros jobs mexem no vault sem pegar a nossa trava. Se um arquivo muda ou
 * some enquanto o git o lê, o `add` inteiro falha; repetir resolve, porque ele relê a pasta.
 */
function adicionarTudo(home: string): void {
    removerTravaMorta(home);
    for (let tentativa = 1; ; tentativa++) {
        try {
            runGit(["add", "-A"], home);
            return;
        } catch (error) {
            if (tentativa >= TENTATIVAS_ADD) {
                throw error;
            }
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100 * tentativa);
        }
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

    adicionarTudo(home);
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
