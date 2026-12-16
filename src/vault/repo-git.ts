// Descobre a que repositório uma pasta de sessão pertence.
//
// Por que não basta comparar caminhos: um worktree (ex.: os do Orca, em
// `~/orca/workspaces/<Repo>/<branch>`) fica FORA da pasta do repo principal, então
// "o caminho começa com o do repo?" dá falso e a sessão se perde. O git sabe a
// resposta: `--git-common-dir` aponta para o `.git` compartilhado por todos os
// worktrees, e a pasta dele é o repo principal.

import { execFileSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, sep } from "node:path";

const GIT_TIMEOUT_MS = 2_000;

/** Onde o Orca guarda worktrees e onde ficam os repos principais. */
function orcaWorkspaces(): string {
    return join(homedir(), "orca", "workspaces");
}

function raizesDeRepos(): string[] {
    return [join(homedir(), "Projects"), join(homedir(), "orca", "projects")];
}

/** Pastas cujas sessões nunca viram projeto: bots do Orca e o próprio vault. (/tmp não
 * precisa estar aqui: sem repo git, nada vira projeto.) */
export function pastaIgnorada(dir: string, brainHome: string): boolean {
    const ignoradas = [join(homedir(), ".orca"), brainHome];
    return ignoradas.some((base) => dir === base || dir.startsWith(`${base}${sep}`));
}

function gitCommonDir(dir: string): string | null {
    try {
        const saida = execFileSync(
            "git",
            ["-C", dir, "rev-parse", "--path-format=absolute", "--git-common-dir"],
            { encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"], timeout: GIT_TIMEOUT_MS },
        ).trim();
        return saida.length > 0 ? saida : null;
    } catch {
        return null; // não é repositório git (ou git indisponível)
    }
}

/**
 * Repo principal da pasta `dir`, ou `null` se não houver.
 *
 * 1. Pasta existe: pergunta ao git (cobre qualquer worktree).
 * 2. Pasta sumiu (worktree apagado depois do merge) mas segue o padrão do Orca
 *    `~/orca/workspaces/<Repo>/...`: procura `<Repo>` nas raízes conhecidas.
 */
export function repoPrincipal(dir: string): string | null {
    if (existsSync(dir)) {
        const common = gitCommonDir(dir);
        if (common === null || basename(common) !== ".git") {
            return null; // sem git, ou repo "bare" (sem pasta de trabalho)
        }
        const raiz = dirname(common);
        // `~` versionado (dotfiles) não é um projeto.
        return realpathSync(raiz) === realpathSync(homedir()) ? null : raiz;
    }

    const prefixo = `${orcaWorkspaces()}${sep}`;
    if (!dir.startsWith(prefixo)) {
        return null;
    }
    const nomeRepo = dir.slice(prefixo.length).split(sep)[0];
    if (nomeRepo === undefined || nomeRepo.length === 0) {
        return null;
    }
    for (const raiz of raizesDeRepos()) {
        const candidato = join(raiz, nomeRepo);
        if (existsSync(join(candidato, ".git"))) {
            return candidato;
        }
    }
    return null;
}

/** Slug a partir do nome da pasta do repo: "HackBrasil - HumanoBIll" → "hackbrasil-humanobill". */
export function slugDoRepo(repo: string): string {
    return basename(repo)
        .normalize("NFD")
        .replace(/[̀-ͯ]/g, "")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "");
}
