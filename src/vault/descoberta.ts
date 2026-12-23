// Cadastro automático: sessão de trabalho num repo desconhecido vira projeto.
//
// Antes, só sessões em repos cadastrados à mão eram registradas — medido em
// 2026-12-15, ~2/3 do trabalho do mês (HumanoBIll inteiro, worktrees do Orca)
// não deixava rastro. Agora o fim de sessão cadastra o repo sozinho, com
// `ritmo: livre`: log, estado e grafo funcionam, sem cobrar ritmo no painel.

import { basename } from "node:path";
import { withLockSync } from "./lock.js";
import { brainHome, isValidSlug } from "./paths.js";
import { addProject, getProject, projectForPath, projetosInvalidos, type Project } from "./projects.js";
import { pastaIgnorada, repoPrincipal, slugDoRepo } from "./repo-git.js";

/** Slug livre: o do repo, ou com sufixo `-2`, `-3`… se já houver outro projeto com ele. */
function slugDisponivel(base: string): string {
    let slug = base;
    for (let n = 2; getProject(slug) !== null; n++) {
        slug = `${base}-${n}`;
    }
    return slug;
}

/**
 * Projeto da sessão em `cwd`, cadastrando o repo se ele ainda não for conhecido.
 * Devolve `null` para pastas ignoradas (bots, /tmp, vault) ou que não são repo git.
 * Lança erro se precisar cadastrar enquanto houver `projeto.md` inválido.
 */
export function projetoDaSessao(cwd: string): Project | null {
    const conhecido = projectForPath(cwd);
    if (conhecido !== null) {
        return conhecido;
    }
    if (pastaIgnorada(cwd, brainHome())) {
        return null;
    }
    const repo = repoPrincipal(cwd);
    if (repo === null || pastaIgnorada(repo, brainHome())) {
        return null;
    }
    const base = slugDoRepo(repo);
    if (!isValidSlug(base)) {
        return null;
    }

    // Duas sessões do mesmo repo novo terminando juntas: a trava serializa, e a
    // segunda reencontra o projeto que a primeira acabou de criar.
    return withLockSync("projetos-auto", () => {
        const criadoAgora = projectForPath(repo);
        if (criadoAgora !== null) {
            return criadoAgora;
        }
        // Um projeto inválido some da busca por caminho, e o campo `repo` dele pode ser
        // justamente o que falta: este repo pode já ser dele. Cadastrar criaria um duplicado.
        const invalidos = projetosInvalidos();
        if (invalidos.length > 0) {
            const slugs = invalidos.map((p) => p.slug).join(", ");
            throw new Error(
                `Repo ${repo} não foi cadastrado: ele pode ser de um projeto com projeto.md inválido. Corrija antes: ${slugs}.`,
            );
        }
        return addProject({
            slug: slugDisponivel(base),
            nome: basename(repo),
            repo,
            ritmo: "livre",
        });
    });
}

/**
 * Filtro barato para o hook de fim de sessão (que precisa ser rápido): a sessão é de
 * um projeto conhecido ou de um repo que pode virar um. Não cadastra nada.
 */
export function podeSerProjeto(cwd: string): boolean {
    if (projectForPath(cwd) !== null) {
        return true;
    }
    if (pastaIgnorada(cwd, brainHome())) {
        return false;
    }
    const repo = repoPrincipal(cwd);
    return repo !== null && !pastaIgnorada(repo, brainHome());
}
