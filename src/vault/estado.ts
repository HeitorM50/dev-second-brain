import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { projectDir } from "./paths.js";

export const ESTADO_MAX_LINHAS = 40;

function countLines(text: string): number {
    if (text.length === 0) {
        return 0;
    }
    return text.replace(/\r?\n$/, "").split(/\r?\n/).length;
}

/** Lê `projetos/<slug>/estado.md`, ou retorna `null` se ainda não existir. */
export function readEstado(slug: string): string | null {
    const filePath = join(projectDir(slug), "estado.md");
    if (!existsSync(filePath)) {
        return null;
    }
    return readFileSync(filePath, "utf-8");
}

/**
 * Grava `projetos/<slug>/estado.md` de forma atômica (tmp + rename).
 * Emite aviso no stderr se ultrapassar `ESTADO_MAX_LINHAS`.
 */
export function writeEstado(slug: string, markdown: string): void {
    const dir = projectDir(slug);
    mkdirSync(dir, { recursive: true });

    const lines = countLines(markdown);
    if (lines > ESTADO_MAX_LINHAS) {
        process.stderr.write(
            `[aviso] estado.md de "${slug}" tem ${lines} linhas (recomendado: até ${ESTADO_MAX_LINHAS}).\n`,
        );
    }

    const targetPath = join(dir, "estado.md");
    const tmpPath = join(
        dir,
        `.estado.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`,
    );

    try {
        writeFileSync(tmpPath, markdown, "utf-8");
        renameSync(tmpPath, targetPath);
    } catch (error) {
        if (existsSync(tmpPath)) {
            try {
                unlinkSync(tmpPath);
            } catch {
                // ignora erro de limpeza
            }
        }
        throw error;
    }
}
