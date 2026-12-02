import { homedir } from "node:os";
import { join, resolve, sep } from "node:path";

const SLUG_PATTERN = /^[a-z0-9-]+$/;

/** Expande "~" ou "~/..." para caminho absoluto. */
export function expandHome(p: string): string {
    const trimmed = p.trim();
    if (trimmed === "~") {
        return resolve(homedir());
    }
    if (trimmed.startsWith("~/")) {
        return resolve(homedir(), trimmed.slice(2));
    }
    return resolve(trimmed);
}

/** Raiz do vault central: `BRAIN_HOME` ou `~/second-brain` (sempre absoluto). */
export function brainHome(): string {
    const envHome = process.env["BRAIN_HOME"]?.trim();
    if (envHome !== undefined && envHome.length > 0) {
        return expandHome(envHome);
    }
    return expandHome("~/second-brain");
}

/** Diretório interno do motor (`<home>/.brain`). */
export function internalDir(): string {
    return join(brainHome(), ".brain");
}

/** Diretório de projetos do vault (`<home>/projetos`). */
export function projectsDir(): string {
    return join(brainHome(), "projetos");
}

/** Valida se o slug segue `[a-z0-9-]+`, impedindo path traversal. */
export function isValidSlug(slug: string): boolean {
    return SLUG_PATTERN.test(slug);
}

/** Diretório de um projeto (`<home>/projetos/<slug>`), validando o slug. */
export function projectDir(slug: string): string {
    if (!isValidSlug(slug)) {
        throw new Error(
            `Slug inválido "${slug}": use apenas letras minúsculas, dígitos e hífen ([a-z0-9-]+).`,
        );
    }

    const base = projectsDir();
    const full = resolve(base, slug);
    if (!full.startsWith(`${base}${sep}`)) {
        throw new Error(`Slug inválido "${slug}": caminho fora do diretório de projetos.`);
    }
    return full;
}
