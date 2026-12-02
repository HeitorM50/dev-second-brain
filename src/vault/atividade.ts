import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { projectDir } from "./paths.js";
import { listProjects, type Project } from "./projects.js";

const MS_PER_DAY = 86_400_000;
const LOG_DATE_FILE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})\.md$/;
const LOG_TIME_HEADER_PATTERN = /^##\s+(\d{2}):(\d{2})\b/gm;

export type UltimaAtividade = {
    quando: Date | null;
    fonte: "git" | "log" | null;
    erro?: string;
};

export type EsfriandoItem = {
    project: Project;
    dias: number | null;
    atrasado: boolean;
    erro?: string;
};

function formatLocalYmd(date: Date): string {
    const year = String(date.getFullYear()).padStart(4, "0");
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
}

function readLastGitCommitDate(repoPath: string): { quando: Date | null; erro?: string } {
    if (!existsSync(repoPath)) {
        return { quando: null, erro: `Repositório não encontrado: ${repoPath}` };
    }

    try {
        const output = execFileSync("git", ["-C", repoPath, "log", "-1", "--all", "--format=%cI"], {
            encoding: "utf-8",
            stdio: ["ignore", "pipe", "pipe"],
        }).trim();

        if (output.length === 0) {
            return { quando: null, erro: `Repositório sem commits: ${repoPath}` };
        }

        const parsed = new Date(output);
        if (Number.isNaN(parsed.getTime())) {
            return {
                quando: null,
                erro: `Data de commit inválida em ${repoPath}: "${output}"`,
            };
        }

        return { quando: parsed };
    } catch (error) {
        const err = error as { stderr?: string; message?: string };
        const stderr = (err.stderr ?? err.message ?? String(error)).trim();
        const lower = stderr.toLowerCase();

        if (lower.includes("does not have any commits") || lower.includes("no commits")) {
            return { quando: null, erro: `Repositório sem commits: ${repoPath}` };
        }
        if (lower.includes("not a git repository")) {
            return { quando: null, erro: `Caminho não é um repositório git: ${repoPath}` };
        }
        return {
            quando: null,
            erro: `Erro ao consultar git em ${repoPath}: ${stderr}`,
        };
    }
}

function parseLogFileDate(filePath: string, fileName: string): Date | null {
    let mtime: Date | null = null;
    try {
        mtime = statSync(filePath).mtime;
    } catch {
        return null;
    }

    const match = LOG_DATE_FILE_PATTERN.exec(fileName);
    if (match === null) {
        return mtime;
    }

    const year = Number.parseInt(match[1] ?? "", 10);
    const month = Number.parseInt(match[2] ?? "", 10);
    const day = Number.parseInt(match[3] ?? "", 10);
    const expectedYmd = `${match[1]}-${match[2]}-${match[3]}`;

    const calendarCheck = new Date(year, month - 1, day);
    if (
        Number.isNaN(calendarCheck.getTime())
        || calendarCheck.getFullYear() !== year
        || calendarCheck.getMonth() !== month - 1
        || calendarCheck.getDate() !== day
    ) {
        return null;
    }

    if (formatLocalYmd(mtime) === expectedYmd) {
        return mtime;
    }

    // Se o arquivo tem data no nome diferente do mtime (ex.: sincronizado ou data forjada),
    // usa a data do nome e o último horário `## HH:MM` registrado no arquivo, se houver.
    let hour = 0;
    let minute = 0;
    try {
        const content = readFileSync(filePath, "utf-8");
        for (const m of content.matchAll(LOG_TIME_HEADER_PATTERN)) {
            const h = Number.parseInt(m[1] ?? "", 10);
            const min = Number.parseInt(m[2] ?? "", 10);
            if (h >= 0 && h <= 23 && min >= 0 && min <= 59) {
                hour = h;
                minute = min;
            }
        }
    } catch {
        // ignora erro de leitura e mantém 00:00
    }

    const parsed = new Date(year, month - 1, day, hour, minute, 0, 0);
    if (Number.isNaN(parsed.getTime()) || formatLocalYmd(parsed) !== expectedYmd) {
        return null;
    }
    return parsed;
}

function readLatestLogDate(slug: string): Date | null {
    let logDir: string;
    try {
        logDir = join(projectDir(slug), "log");
    } catch {
        return null;
    }

    if (!existsSync(logDir)) {
        return null;
    }

    let latest: Date | null = null;
    for (const entry of readdirSync(logDir, { withFileTypes: true })) {
        if (!entry.isFile() || entry.name.startsWith(".")) {
            continue;
        }
        const date = parseLogFileDate(join(logDir, entry.name), entry.name);
        if (date !== null && (latest === null || date.getTime() > latest.getTime())) {
            latest = date;
        }
    }

    return latest;
}

/**
 * Calcula a última atividade de um projeto: a mais recente entre o último commit do
 * repositório git e o arquivo mais recente em `projetos/<slug>/log/`.
 * Nunca lança erro por repositório inexistente ou sem commits.
 */
export function ultimaAtividade(p: Project): UltimaAtividade {
    const gitResult = readLastGitCommitDate(p.repo);
    const logDate = readLatestLogDate(p.slug);

    if (gitResult.quando !== null && logDate !== null) {
        if (gitResult.quando.getTime() >= logDate.getTime()) {
            return { quando: gitResult.quando, fonte: "git" };
        }
        return { quando: logDate, fonte: "log" };
    }

    if (gitResult.quando !== null) {
        return { quando: gitResult.quando, fonte: "git" };
    }

    if (logDate !== null) {
        const result: UltimaAtividade = { quando: logDate, fonte: "log" };
        if (gitResult.erro !== undefined) {
            result.erro = gitResult.erro;
        }
        return result;
    }

    return {
        quando: null,
        fonte: null,
        erro: gitResult.erro ?? "Nenhuma atividade encontrada.",
    };
}

/**
 * Avalia projetos com status `ativo`, calculando dias desde a última atividade e
 * se passaram do ritmo (`dias > ritmoDias`), ordenados do mais atrasado ao menos.
 */
export function esfriando(agora = new Date()): EsfriandoItem[] {
    const ativos = listProjects().filter((p) => p.status === "ativo");
    const agoraMs = agora.getTime();

    const items: EsfriandoItem[] = ativos.map((project) => {
        const atividade = ultimaAtividade(project);
        if (atividade.quando === null) {
            const item: EsfriandoItem = {
                project,
                dias: null,
                atrasado: false,
            };
            if (atividade.erro !== undefined) {
                item.erro = atividade.erro;
            }
            return item;
        }

        const diffMs = agoraMs - atividade.quando.getTime();
        const dias = Math.max(0, Math.floor(diffMs / MS_PER_DAY));
        const item: EsfriandoItem = {
            project,
            dias,
            atrasado: dias > project.ritmoDias,
        };
        if (atividade.erro !== undefined) {
            item.erro = atividade.erro;
        }
        return item;
    });

    return items.sort((a, b) => {
        if (a.dias === null && b.dias === null) {
            return a.project.slug.localeCompare(b.project.slug);
        }
        if (a.dias === null) {
            return 1;
        }
        if (b.dias === null) {
            return -1;
        }

        const excessoA = a.dias - a.project.ritmoDias;
        const excessoB = b.dias - b.project.ritmoDias;
        if (excessoB !== excessoA) {
            return excessoB - excessoA;
        }
        if (b.dias !== a.dias) {
            return b.dias - a.dias;
        }
        return a.project.slug.localeCompare(b.project.slug);
    });
}
