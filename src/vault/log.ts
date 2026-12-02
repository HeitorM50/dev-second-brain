import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { projectDir } from "./paths.js";

function pad2(n: number): string {
    return String(n).padStart(2, "0");
}

function formatDateYmd(date: Date): string {
    const year = String(date.getFullYear()).padStart(4, "0");
    const month = pad2(date.getMonth() + 1);
    const day = pad2(date.getDate());
    return `${year}-${month}-${day}`;
}

function formatTimeHm(date: Date): string {
    return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

/**
 * Calcula o prefixo separador necessário caso o arquivo já exista com conteúdo
 * editado manualmente sem linha em branco final. Nunca lança por ENOENT.
 */
function separatorForExistingFile(filePath: string): string {
    let existing: string;
    try {
        existing = readFileSync(filePath, "utf-8");
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
            return "";
        }
        throw error;
    }

    if (existing.length === 0 || existing.endsWith("\n\n")) {
        return "";
    }
    return existing.endsWith("\n") ? "\n" : "\n\n";
}

/**
 * Acrescenta em `projetos/<slug>/log/AAAA-MM-DD.md` um bloco
 * `## HH:MM · <titulo>\n<corpo>\n` usando sempre `O_APPEND` (`appendFileSync`),
 * sem nunca truncar ou reescrever o arquivo, e devolve o caminho absoluto.
 */
export function appendLog(
    slug: string,
    entry: { titulo: string; corpo: string; quando?: Date | undefined },
): string {
    const titulo = entry.titulo.trim();
    if (titulo.length === 0) {
        throw new Error("Título da entrada de log não pode ser vazio.");
    }

    const when = entry.quando ?? new Date();
    const logDir = join(projectDir(slug), "log");
    mkdirSync(logDir, { recursive: true });

    const filePath = join(logDir, `${formatDateYmd(when)}.md`);
    const body = entry.corpo.replace(/\r\n/g, "\n").trimEnd();
    const block =
        body.length > 0
            ? `## ${formatTimeHm(when)} · ${titulo}\n${body}\n\n`
            : `## ${formatTimeHm(when)} · ${titulo}\n\n`;

    const prefix = separatorForExistingFile(filePath);
    appendFileSync(filePath, `${prefix}${block}`, "utf-8");

    return filePath;
}
