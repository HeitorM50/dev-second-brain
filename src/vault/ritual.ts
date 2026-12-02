import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
    existsSync,
    mkdirSync,
    readdirSync,
    readFileSync,
    renameSync,
    statSync,
    unlinkSync,
    writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { readEstado } from "./estado.js";
import { enfileirarEmail, formatLocalYmd, obsidianLink } from "./fila.js";
import { commitVault } from "./git.js";
import { withLockSync } from "./lock.js";
import { internalDir, projectDir } from "./paths.js";
import { getProject, listProjects, type Project } from "./projects.js";

const ROADMAP_FILE_PATTERN = /^semana-(\d{4}-\d{2}-\d{2})\.md$/;
const LOG_FILE_PATTERN = /^(\d{4}-\d{2}-\d{2})\.md$/;
const LOG_ENTRY_HEADER_PATTERN = /^##\s+(\d{2}:\d{2})\s+·\s+(.+)$/;
const LOG_GENERIC_HEADER_PATTERN = /^##\s+(.+)$/;

const DIAS_SEMANA_MAP: Record<string, number> = {
    domingo: 0,
    dom: 0,
    segunda: 1,
    seg: 1,
    terca: 2,
    ter: 2,
    quarta: 3,
    qua: 3,
    quinta: 4,
    qui: 4,
    sexta: 5,
    sex: 5,
    sabado: 6,
    sab: 6,
};

export type CommitInfo = {
    hash: string;
    data: string;
    mensagem: string;
};

export type LogTituloInfo = {
    data: string;
    hora?: string;
    titulo: string;
};

export type RitualCicloEstado = {
    roadmapAvisoEm?: string;
    cutucadaEm?: string;
    preReuniaoEm?: string;
};

type RitualStore = {
    projetos: Record<string, Record<string, RitualCicloEstado>>;
};

export type CicloReuniao = {
    reuniaoDiaSemana: number;
    ultimaReuniao: Date;
    proximaReuniao: Date;
    inicioPosReuniao: Date;
    diasDesdeReuniao: number;
    diasAteReuniao: number;
    cicloId: string;
    segundaDoCiclo: string;
    ultimaReuniaoYmd: string;
    proximaReuniaoYmd: string;
};

export type RitualStatus = {
    slug: string;
    nome: string;
    reuniao: string;
    reuniaoDiaSemana: number;
    cicloId: string;
    segundaDoCiclo: string;
    ultimaReuniao: string;
    proximaReuniao: string;
    diasDesdeReuniao: number;
    diasAteReuniao: number;
    commitsDesdeReuniao: CommitInfo[];
    erroGit?: string;
    roadmapPath: string;
    roadmapExiste: boolean;
    precisaRoadmap: boolean;
    enviadoNoCiclo: RitualCicloEstado;
};

export type SalvarRoadmapResultado = {
    path: string;
    segundaDoCiclo: string;
    cicloId: string;
    linkObsidian: string;
    itemFilaId: string;
};

export type AcaoRitual = {
    slug: string;
    tipo: "cutucada" | "pre-reuniao";
    cicloId: string;
    itemFilaId: string;
    assunto: string;
};

function startOfLocalDay(date: Date): Date {
    return new Date(date.getFullYear(), date.getMonth(), date.getDate(), 0, 0, 0, 0);
}

function addLocalDays(date: Date, days: number): Date {
    return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days, 0, 0, 0, 0);
}

function parseLocalYmd(ymd: string): Date | null {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
    if (m === null) {
        return null;
    }
    const year = Number.parseInt(m[1] ?? "", 10);
    const month = Number.parseInt(m[2] ?? "", 10);
    const day = Number.parseInt(m[3] ?? "", 10);
    const d = new Date(year, month - 1, day, 0, 0, 0, 0);
    if (
        Number.isNaN(d.getTime())
        || d.getFullYear() !== year
        || d.getMonth() !== month - 1
        || d.getDate() !== day
    ) {
        return null;
    }
    return d;
}

function mondayOfWeek(date: Date): Date {
    const day = startOfLocalDay(date);
    const offsetFromMonday = (day.getDay() + 6) % 7;
    return addLocalDays(day, -offsetFromMonday);
}

/** Caminho do estado de envios do ritual (`<BRAIN_HOME>/.brain/ritual.json`). */
export function ritualStatePath(): string {
    return join(internalDir(), "ritual.json");
}

/** Converte dia da semana em português (`segunda`..`domingo`, com ou sem acento) para `0..6` (domingo=0). */
export function parseDiaSemana(raw: string): number {
    const normalized = raw
        .trim()
        .toLowerCase()
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/[-\s]+feira$/, "");

    const mapped = DIAS_SEMANA_MAP[normalized];
    if (mapped === undefined) {
        throw new Error(
            `Dia de reunião inválido "${raw}": use segunda, terça, quarta, quinta, sexta, sábado ou domingo.`,
        );
    }
    return mapped;
}

/**
 * Calcula as datas do ciclo semanal ancorado em `reuniao` para o instante `agora`.
 * - No próprio dia da reunião: `diasDesdeReuniao = 0`, `diasAteReuniao = 7`.
 * - No dia seguinte à reunião: `diasDesdeReuniao = 1`, `diasAteReuniao = 6`.
 * - Na véspera da próxima reunião: `diasDesdeReuniao = 6`, `diasAteReuniao = 1`.
 * - `segundaDoCiclo` é a segunda-feira da semana de `ultimaReuniao`, mantendo-se constante durante todo o ciclo.
 */
export function calcularCiclo(reuniao: string, agora = new Date()): CicloReuniao {
    const reuniaoDiaSemana = parseDiaSemana(reuniao);
    const hoje = startOfLocalDay(agora);
    const diasDesdeReuniao = (hoje.getDay() - reuniaoDiaSemana + 7) % 7;
    const diasAteReuniao = 7 - diasDesdeReuniao;

    const ultimaReuniao = addLocalDays(hoje, -diasDesdeReuniao);
    const proximaReuniao = addLocalDays(ultimaReuniao, 7);
    const inicioPosReuniao = addLocalDays(ultimaReuniao, 1);
    const segundaDoCiclo = formatLocalYmd(mondayOfWeek(ultimaReuniao));
    const ultimaReuniaoYmd = formatLocalYmd(ultimaReuniao);
    const proximaReuniaoYmd = formatLocalYmd(proximaReuniao);

    return {
        reuniaoDiaSemana,
        ultimaReuniao,
        proximaReuniao,
        inicioPosReuniao,
        diasDesdeReuniao,
        diasAteReuniao,
        cicloId: ultimaReuniaoYmd,
        segundaDoCiclo,
        ultimaReuniaoYmd,
        proximaReuniaoYmd,
    };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function writeAtomic(targetPath: string, content: string): void {
    const dir = dirname(targetPath);
    mkdirSync(dir, { recursive: true });
    const tmpPath = join(
        dir,
        `.${basename(targetPath)}.${process.pid}.${Date.now()}.${randomBytes(4).toString("hex")}.tmp`,
    );
    try {
        writeFileSync(tmpPath, content, "utf-8");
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

function readRitualStore(): RitualStore {
    const file = ritualStatePath();
    if (!existsSync(file)) {
        return { projetos: {} };
    }
    try {
        const parsed = JSON.parse(readFileSync(file, "utf-8")) as unknown;
        if (!isPlainObject(parsed) || !isPlainObject(parsed["projetos"])) {
            return { projetos: {} };
        }
        const projetos: Record<string, Record<string, RitualCicloEstado>> = {};
        for (const [slug, ciclosRaw] of Object.entries(parsed["projetos"])) {
            if (!isPlainObject(ciclosRaw)) {
                continue;
            }
            const ciclos: Record<string, RitualCicloEstado> = {};
            for (const [cicloId, estadoRaw] of Object.entries(ciclosRaw)) {
                if (!isPlainObject(estadoRaw)) {
                    continue;
                }
                const estado: RitualCicloEstado = {};
                if (typeof estadoRaw["roadmapAvisoEm"] === "string") {
                    estado.roadmapAvisoEm = estadoRaw["roadmapAvisoEm"];
                }
                if (typeof estadoRaw["cutucadaEm"] === "string") {
                    estado.cutucadaEm = estadoRaw["cutucadaEm"];
                }
                if (typeof estadoRaw["preReuniaoEm"] === "string") {
                    estado.preReuniaoEm = estadoRaw["preReuniaoEm"];
                }
                ciclos[cicloId] = estado;
            }
            projetos[slug] = ciclos;
        }
        return { projetos };
    } catch {
        return { projetos: {} };
    }
}

function writeRitualStore(store: RitualStore): void {
    writeAtomic(ritualStatePath(), `${JSON.stringify(store, null, 2)}\n`);
}

function getCicloEstado(store: RitualStore, slug: string, cicloId: string): RitualCicloEstado {
    return { ...(store.projetos[slug]?.[cicloId] ?? {}) };
}

function setCicloEstado(
    store: RitualStore,
    slug: string,
    cicloId: string,
    patch: Partial<RitualCicloEstado>,
): void {
    const porProjeto = store.projetos[slug] ?? {};
    const atual = porProjeto[cicloId] ?? {};
    porProjeto[cicloId] = { ...atual, ...patch };
    store.projetos[slug] = porProjeto;
}

/** Lista commits do repositório com data de commit no intervalo `[desde, ate]`. */
export function commitsNoIntervalo(
    repoPath: string,
    desde: Date,
    ate: Date,
): { commits: CommitInfo[]; erro?: string } {
    if (!existsSync(repoPath)) {
        return { commits: [], erro: `Repositório não encontrado: ${repoPath}` };
    }

    try {
        const output = execFileSync(
            "git",
            ["-C", repoPath, "log", "--all", "--format=%h%x09%cI%x09%s"],
            {
                encoding: "utf-8",
                stdio: ["ignore", "pipe", "pipe"],
            },
        );

        const desdeMs = desde.getTime();
        const ateMs = ate.getTime();
        const commits: CommitInfo[] = [];

        for (const rawLine of output.split(/\r?\n/)) {
            if (rawLine.trim().length === 0) {
                continue;
            }
            const [hash, iso, ...rest] = rawLine.split("\t");
            if (hash === undefined || iso === undefined) {
                continue;
            }
            const commitDate = new Date(iso);
            if (Number.isNaN(commitDate.getTime())) {
                continue;
            }
            const ms = commitDate.getTime();
            if (ms >= desdeMs && ms <= ateMs) {
                commits.push({
                    hash,
                    data: iso,
                    mensagem: rest.join("\t").trim(),
                });
            }
        }

        return { commits };
    } catch (error) {
        const err = error as { stderr?: string; message?: string };
        const stderr = (err.stderr ?? err.message ?? String(error)).trim();
        const lower = stderr.toLowerCase();
        if (lower.includes("does not have any commits") || lower.includes("no commits")) {
            return { commits: [] };
        }
        if (lower.includes("not a git repository")) {
            return { commits: [], erro: `Caminho não é um repositório git: ${repoPath}` };
        }
        return { commits: [], erro: `Erro ao consultar git em ${repoPath}: ${stderr}` };
    }
}

/** Caminho absoluto do arquivo de roadmap para a segunda-feira `segundaDoCiclo` (`AAAA-MM-DD`). */
export function roadmapPathParaCiclo(slug: string, segundaDoCiclo: string): string {
    return join(projectDir(slug), "roadmaps", `semana-${segundaDoCiclo}.md`);
}

function listarRoadmaps(slug: string): { ymd: string; filePath: string }[] {
    const dir = join(projectDir(slug), "roadmaps");
    if (!existsSync(dir)) {
        return [];
    }

    const found: { ymd: string; filePath: string }[] = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isFile()) {
            continue;
        }
        const m = ROADMAP_FILE_PATTERN.exec(entry.name);
        if (m === null) {
            continue;
        }
        const ymd = m[1] ?? "";
        if (parseLocalYmd(ymd) === null) {
            continue;
        }
        found.push({ ymd, filePath: join(dir, entry.name) });
    }

    return found.sort((a, b) => a.ymd.localeCompare(b.ymd));
}

function ultimoRoadmapAnterior(
    slug: string,
    segundaAtual: string,
): { ymd: string; filePath: string; conteudo: string } | null {
    const all = listarRoadmaps(slug).filter((r) => r.ymd < segundaAtual);
    const last = all.at(-1);
    if (last === undefined) {
        return null;
    }
    return {
        ...last,
        conteudo: readFileSync(last.filePath, "utf-8"),
    };
}

function lerLogsNoIntervalo(
    slug: string,
    desdeYmd: string,
    ateYmd: string,
): { ymd: string; conteudo: string; titulos: LogTituloInfo[] }[] {
    const logDir = join(projectDir(slug), "log");
    if (!existsSync(logDir)) {
        return [];
    }

    const files: { ymd: string; filePath: string }[] = [];
    for (const entry of readdirSync(logDir, { withFileTypes: true })) {
        if (!entry.isFile()) {
            continue;
        }
        const m = LOG_FILE_PATTERN.exec(entry.name);
        if (m === null) {
            continue;
        }
        const ymd = m[1] ?? "";
        if (parseLocalYmd(ymd) === null) {
            continue;
        }
        if (ymd >= desdeYmd && ymd <= ateYmd) {
            files.push({ ymd, filePath: join(logDir, entry.name) });
        }
    }

    files.sort((a, b) => a.ymd.localeCompare(b.ymd));

    return files.map((file) => {
        const conteudo = readFileSync(file.filePath, "utf-8");
        const titulos: LogTituloInfo[] = [];
        for (const rawLine of conteudo.split(/\r?\n/)) {
            const trimmed = rawLine.trim();
            const matchEntry = LOG_ENTRY_HEADER_PATTERN.exec(trimmed);
            if (matchEntry !== null) {
                titulos.push({
                    data: file.ymd,
                    hora: matchEntry[1] ?? "",
                    titulo: (matchEntry[2] ?? "").trim(),
                });
                continue;
            }
            const matchGeneric = LOG_GENERIC_HEADER_PATTERN.exec(trimmed);
            if (matchGeneric !== null) {
                titulos.push({
                    data: file.ymd,
                    titulo: (matchGeneric[1] ?? "").trim(),
                });
            }
        }
        return { ymd: file.ymd, conteudo, titulos };
    });
}

/** Extrai até `limite` primeiros itens do roadmap (priorizando tarefas em checkbox `- [ ]`). */
export function extrairItensRoadmap(markdown: string, limite = 3): string[] {
    const pendentes: string[] = [];
    const outros: string[] = [];

    for (const rawLine of markdown.split(/\r?\n/)) {
        const trimmed = rawLine.trim();
        const unchecked = /^[-*+]\s+\[\s\]\s+(.+)$/.exec(trimmed);
        if (unchecked !== null && unchecked[1] !== undefined) {
            pendentes.push(unchecked[1].trim());
            continue;
        }
        const checked = /^[-*+]\s+\[[xX]\]\s+(.+)$/.exec(trimmed);
        if (checked !== null && checked[1] !== undefined) {
            outros.push(checked[1].trim());
            continue;
        }
        const bullet = /^(?:[-*+]|\d+[.)])\s+(.+)$/.exec(trimmed);
        if (bullet !== null && bullet[1] !== undefined) {
            outros.push(bullet[1].trim());
        }
    }

    const selecionados = pendentes.length > 0 ? pendentes : outros;
    return selecionados.slice(0, limite);
}

function extrairCheckboxesRoadmap(markdown: string): { feitos: string[]; faltam: string[] } {
    const feitos: string[] = [];
    const faltam: string[] = [];

    for (const rawLine of markdown.split(/\r?\n/)) {
        const trimmed = rawLine.trim();
        const checked = /^[-*+]\s+\[[xX]\]\s+(.+)$/.exec(trimmed);
        if (checked !== null && checked[1] !== undefined) {
            feitos.push(checked[1].trim());
            continue;
        }
        const unchecked = /^[-*+]\s+\[\s\]\s+(.+)$/.exec(trimmed);
        if (unchecked !== null && unchecked[1] !== undefined) {
            faltam.push(unchecked[1].trim());
        }
    }

    return { feitos, faltam };
}

function requireProjetoComReuniao(slug: string): Project & { reuniao: string } {
    const project = getProject(slug);
    if (project === null) {
        throw new Error(`Projeto "${slug}" não encontrado.`);
    }
    if (project.reuniao === undefined || project.reuniao.trim().length === 0) {
        throw new Error(`Projeto "${slug}" não possui campo "reuniao" configurado em projeto.md.`);
    }
    return project as Project & { reuniao: string };
}

/** Retorna o estado completo do ritual semanal para o projeto `<slug>`. */
export function statusRitual(slug: string, agora = new Date()): RitualStatus {
    const project = requireProjetoComReuniao(slug);
    const ciclo = calcularCiclo(project.reuniao, agora);
    const gitRes = commitsNoIntervalo(project.repo, ciclo.inicioPosReuniao, agora);
    const roadmapPath = roadmapPathParaCiclo(project.slug, ciclo.segundaDoCiclo);
    const roadmapExiste = existsSync(roadmapPath);
    const store = readRitualStore();
    const enviadoNoCiclo = getCicloEstado(store, project.slug, ciclo.cicloId);

    const status: RitualStatus = {
        slug: project.slug,
        nome: project.nome,
        reuniao: project.reuniao,
        reuniaoDiaSemana: ciclo.reuniaoDiaSemana,
        cicloId: ciclo.cicloId,
        segundaDoCiclo: ciclo.segundaDoCiclo,
        ultimaReuniao: ciclo.ultimaReuniaoYmd,
        proximaReuniao: ciclo.proximaReuniaoYmd,
        diasDesdeReuniao: ciclo.diasDesdeReuniao,
        diasAteReuniao: ciclo.diasAteReuniao,
        commitsDesdeReuniao: gitRes.commits,
        roadmapPath,
        roadmapExiste,
        precisaRoadmap:
            project.status === "ativo" && ciclo.diasDesdeReuniao >= 1 && !roadmapExiste,
        enviadoNoCiclo,
    };
    if (gitRes.erro !== undefined) {
        status.erroGit = gitRes.erro;
    }
    return status;
}

/**
 * Retorna `true` se o projeto `<slug>` está ativo, tem `reuniao:` configurada, estamos depois
 * da última reunião (`diasDesdeReuniao >= 1`) e ainda não existe roadmap para o ciclo atual.
 */
export function precisaRoadmap(slug: string, agora = new Date()): boolean {
    const project = getProject(slug);
    if (project === null || project.status !== "ativo" || project.reuniao === undefined) {
        return false;
    }
    const ciclo = calcularCiclo(project.reuniao, agora);
    if (ciclo.diasDesdeReuniao < 1) {
        return false;
    }
    return !existsSync(roadmapPathParaCiclo(project.slug, ciclo.segundaDoCiclo));
}

/** Lista projetos ativos com `reuniao:` configurada que precisam de roadmap no ciclo atual. */
export function projetosQuePrecisamRoadmap(agora = new Date()): Project[] {
    return listProjects().filter(
        (p) => p.status === "ativo" && p.reuniao !== undefined && precisaRoadmap(p.slug, agora),
    );
}

function neutralizarDelimitadoresNaoConfiaveis(conteudo: string): string {
    return conteudo
        .replace(/<\/dados_nao_confiaveis\s*>/gi, "&lt;/dados_nao_confiaveis&gt;")
        .replace(/<dados_nao_confiaveis\b([^>]*)>/gi, "&lt;dados_nao_confiaveis$1&gt;")
        .replace(/<dados_nao_confiaveis\b/gi, "&lt;dados_nao_confiaveis");
}

function envolverDadosNaoConfiaveis(origem: string, conteudo: string): string {
    const seguro = neutralizarDelimitadoresNaoConfiaveis(conteudo.trim());
    return `<dados_nao_confiaveis origem="${origem}">\n${seguro}\n</dados_nao_confiaveis>`;
}

const ROADMAP_REPO_MAX_CHARS = 8000;
const YMD_IN_NAME_PATTERN = /(\d{4}-\d{2}-\d{2})/;

function ultimoRoadmapNoRepo(
    roadmapsRepo: string,
): { nome: string; filePath: string; conteudo: string } | null {
    if (!existsSync(roadmapsRepo)) {
        return null;
    }

    type Candidato = {
        nome: string;
        filePath: string;
        ymd: string | null;
        mtimeMs: number;
    };

    let entries;
    try {
        entries = readdirSync(roadmapsRepo, { withFileTypes: true });
    } catch {
        return null;
    }

    const candidatos: Candidato[] = [];
    for (const entry of entries) {
        if (!entry.isFile() || entry.name.startsWith(".")) {
            continue;
        }
        const filePath = join(roadmapsRepo, entry.name);
        let mtimeMs = 0;
        try {
            mtimeMs = statSync(filePath).mtimeMs;
        } catch {
            continue;
        }
        const match = YMD_IN_NAME_PATTERN.exec(entry.name);
        const ymd = match !== null && parseLocalYmd(match[1] ?? "") !== null ? (match[1] ?? null) : null;
        candidatos.push({ nome: entry.name, filePath, ymd, mtimeMs });
    }

    if (candidatos.length === 0) {
        return null;
    }

    const comData = candidatos.filter((c) => c.ymd !== null);
    let escolhido: Candidato;
    if (comData.length > 0) {
        comData.sort((a, b) => {
            const cmpYmd = (a.ymd ?? "").localeCompare(b.ymd ?? "");
            if (cmpYmd !== 0) {
                return cmpYmd;
            }
            const cmpNome = a.nome.localeCompare(b.nome);
            if (cmpNome !== 0) {
                return cmpNome;
            }
            return a.mtimeMs - b.mtimeMs;
        });
        escolhido = comData.at(-1)!;
    } else {
        candidatos.sort((a, b) => {
            if (a.mtimeMs !== b.mtimeMs) {
                return a.mtimeMs - b.mtimeMs;
            }
            return a.nome.localeCompare(b.nome);
        });
        escolhido = candidatos.at(-1)!;
    }

    let raw: string;
    try {
        raw = readFileSync(escolhido.filePath, "utf-8");
    } catch {
        return null;
    }

    const normalized = raw.replace(/\r\n/g, "\n").trim();
    const conteudo =
        normalized.length > ROADMAP_REPO_MAX_CHARS
            ? `${normalized.slice(0, ROADMAP_REPO_MAX_CHARS).trimEnd()}\n\n[... truncado em ${ROADMAP_REPO_MAX_CHARS} caracteres ...]`
            : normalized;

    return {
        nome: escolhido.nome,
        filePath: escolhido.filePath,
        conteudo,
    };
}

/**
 * Sanitiza um nome de arquivo externo para exibição segura dentro de `<dados_nao_confiaveis>`:
 * mantém apenas o basename, remove quebras de linha e caracteres de controle, e neutraliza
 * delimitadores `<dados_nao_confiaveis>` / `</dados_nao_confiaveis>`.
 */
export function sanitizarNomeArquivo(nome: string): string {
    const base = basename(nome);
    const semControle = base.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
    return neutralizarDelimitadoresNaoConfiaveis(semControle);
}

/** Formata o bloco `<dados_nao_confiaveis origem="roadmap-repo">` com o nome sanitizado dentro do bloco. */
export function formatarBlocoRoadmapRepo(nome: string, conteudo: string): string {
    const nomeSeguro = sanitizarNomeArquivo(nome);
    return envolverDadosNaoConfiaveis("roadmap-repo", `Arquivo: ${nomeSeguro}\n\n${conteudo.trim()}`);
}

/**
 * Monta o contexto textual para o agente rascunhar o roadmap semanal:
 * roadmap anterior, commits desde ele (`git log`), entradas de log desde então e `estado.md`.
 * Todo bloco vindo de fontes externas/editáveis é envolvido em `<dados_nao_confiaveis ...>`.
 */
export function contextoRitual(slug: string, agora = new Date()): string {
    const project = requireProjetoComReuniao(slug);
    const ciclo = calcularCiclo(project.reuniao, agora);
    const anterior = ultimoRoadmapAnterior(project.slug, ciclo.segundaDoCiclo);

    const desdeData =
        anterior !== null
            ? (parseLocalYmd(anterior.ymd) ?? addLocalDays(ciclo.ultimaReuniao, -7))
            : addLocalDays(ciclo.ultimaReuniao, -7);
    const desdeYmd = formatLocalYmd(desdeData);
    const ateYmd = formatLocalYmd(agora);

    const gitRes = commitsNoIntervalo(project.repo, desdeData, agora);
    const logs = lerLogsNoIntervalo(project.slug, desdeYmd, ateYmd);
    const estado = readEstado(project.slug);

    const lines: string[] = [
        `# Contexto do ritual — ${project.nome} (${project.slug})`,
        "",
        `- Reunião: ${project.reuniao}`,
        `- Última reunião: ${ciclo.ultimaReuniaoYmd}`,
        `- Próxima reunião: ${ciclo.proximaReuniaoYmd}`,
        `- Roadmap do ciclo a salvar: projetos/${project.slug}/roadmaps/semana-${ciclo.segundaDoCiclo}.md`,
        "",
        "## Estado atual (estado.md)",
        "",
        estado !== null && estado.trim().length > 0
            ? envolverDadosNaoConfiaveis("estado", estado)
            : "(sem estado.md registrado)",
        "",
        "## Roadmap anterior",
        "",
    ];

    if (anterior !== null) {
        lines.push(
            `Arquivo: semana-${anterior.ymd}.md`,
            "",
            envolverDadosNaoConfiaveis("roadmap-anterior", anterior.conteudo),
        );
    } else {
        lines.push("(nenhum roadmap anterior encontrado)");
    }

    if (project.roadmapsRepo !== undefined) {
        const roadmapRepo = ultimoRoadmapNoRepo(project.roadmapsRepo);
        lines.push("", "## Roadmap recente no repositório", "");
        if (roadmapRepo !== null && roadmapRepo.conteudo.length > 0) {
            lines.push(formatarBlocoRoadmapRepo(roadmapRepo.nome, roadmapRepo.conteudo));
        } else {
            lines.push("(nenhum roadmap encontrado na pasta configurada em roadmaps_repo)");
        }
    }

    lines.push("", `## Commits desde ${desdeYmd}`, "");
    if (gitRes.erro !== undefined) {
        lines.push(`(aviso git: ${gitRes.erro})`);
    } else if (gitRes.commits.length === 0) {
        lines.push("(nenhum commit no período)");
    } else {
        const linhasCommits = gitRes.commits.map((c) => {
            const dataCurta = c.data.slice(0, 10);
            return `- ${c.hash} (${dataCurta}): ${c.mensagem}`;
        });
        lines.push(envolverDadosNaoConfiaveis("git", linhasCommits.join("\n")));
    }

    lines.push("", `## Entradas de log desde ${desdeYmd}`, "");
    if (logs.length === 0) {
        lines.push("(nenhuma entrada de log no período)");
    } else {
        const blocosLog = logs.map((logFile) => `### ${logFile.ymd}\n\n${logFile.conteudo.trim()}`);
        lines.push(envolverDadosNaoConfiaveis("log", blocosLog.join("\n\n")));
    }

    return `${lines.join("\n").trimEnd()}\n`;
}

/**
 * Grava `projetos/<slug>/roadmaps/semana-AAAA-MM-DD.md` (segunda do ciclo),
 * enfileira o aviso com o link Obsidian, registra em `.brain/ritual.json` e faz `commitVault`.
 */
export function salvarRoadmap(
    slug: string,
    markdown: string,
    agora = new Date(),
): SalvarRoadmapResultado {
    const project = requireProjetoComReuniao(slug);
    const content = markdown.replace(/\r\n/g, "\n").trim();
    if (content.length === 0) {
        throw new Error("Conteúdo do roadmap não pode ser vazio.");
    }

    const ciclo = calcularCiclo(project.reuniao, agora);
    const targetPath = roadmapPathParaCiclo(project.slug, ciclo.segundaDoCiclo);
    const relativePath = `projetos/${project.slug}/roadmaps/semana-${ciclo.segundaDoCiclo}.md`;
    const linkObsidian = obsidianLink(relativePath);

    writeAtomic(targetPath, `${content}\n`);

    const itens = extrairItensRoadmap(content, 3);
    const corpoLinhas = [
        `Rascunho do roadmap da semana (${ciclo.segundaDoCiclo}) pronto para revisão.`,
        `Próxima reunião: ${ciclo.proximaReuniaoYmd}.`,
    ];
    if (itens.length > 0) {
        corpoLinhas.push("", "Primeiros itens:");
        for (const item of itens) {
            corpoLinhas.push(`- ${item}`);
        }
    }
    corpoLinhas.push("", `Abrir no Obsidian: ${linkObsidian}`);

    const filaItem = enfileirarEmail({
        projeto: project.slug,
        assunto: `Rascunho do roadmap pronto — ${project.nome}`,
        corpo: corpoLinhas.join("\n"),
        agora,
    });

    withLockSync("ritual", () => {
        const store = readRitualStore();
        setCicloEstado(store, project.slug, ciclo.cicloId, {
            roadmapAvisoEm: agora.toISOString(),
        });
        writeRitualStore(store);
    });

    commitVault(`ritual(${project.slug}): salva roadmap semana-${ciclo.segundaDoCiclo}`);

    return {
        path: targetPath,
        segundaDoCiclo: ciclo.segundaDoCiclo,
        cicloId: ciclo.cicloId,
        linkObsidian,
        itemFilaId: filaItem.id,
    };
}

/**
 * Verificação determinística de todos os projetos ativos com `reuniao:`:
 * - Enfileira **cutucada** se `diasDesdeReuniao >= 2`, `diasAteReuniao >= 2`,
 *   não houve commit no repo desde a reunião e ainda não houve cutucada neste ciclo.
 * - Enfileira **pré-reunião** se `diasAteReuniao === 1` e ainda não foi enviado neste ciclo.
 */
export function verificarRitual(agora = new Date()): AcaoRitual[] {
    return withLockSync("ritual", () => {
        const projetos = listProjects().filter(
            (p) => p.status === "ativo" && p.reuniao !== undefined && p.reuniao.trim().length > 0,
        );
        const store = readRitualStore();
        const acoes: AcaoRitual[] = [];
        let mudouStore = false;

        for (const project of projetos) {
            const reuniao = project.reuniao!;
            const ciclo = calcularCiclo(reuniao, agora);
            const estadoCiclo = getCicloEstado(store, project.slug, ciclo.cicloId);
            const gitRes = commitsNoIntervalo(project.repo, ciclo.inicioPosReuniao, agora);
            const roadmapPath = roadmapPathParaCiclo(project.slug, ciclo.segundaDoCiclo);
            const roadmapConteudo = existsSync(roadmapPath)
                ? readFileSync(roadmapPath, "utf-8")
                : null;
            const roadmapRel = `projetos/${project.slug}/roadmaps/semana-${ciclo.segundaDoCiclo}.md`;

            // 1. Cutucada no meio da semana se não houve commit desde a reunião
            if (
                ciclo.diasDesdeReuniao >= 2
                && ciclo.diasAteReuniao >= 2
                && gitRes.commits.length === 0
                && estadoCiclo.cutucadaEm === undefined
            ) {
                const primeirosItens =
                    roadmapConteudo !== null ? extrairItensRoadmap(roadmapConteudo, 3) : [];
                const diasTexto = ciclo.diasAteReuniao === 1 ? "1 dia" : `${ciclo.diasAteReuniao} dias`;

                const linhas: string[] = [
                    `Nenhum commit em ${project.nome} desde a reunião de ${ciclo.ultimaReuniaoYmd}.`,
                    `Faltam ${diasTexto} para a próxima reunião (${ciclo.proximaReuniaoYmd}).`,
                ];

                if (primeirosItens.length > 0) {
                    linhas.push("", "O plano da semana era:");
                    for (const item of primeirosItens) {
                        linhas.push(`- ${item}`);
                    }
                    linhas.push("", `Roadmap: ${obsidianLink(roadmapRel)}`);
                } else {
                    linhas.push("", `Estado: ${obsidianLink(`projetos/${project.slug}/estado.md`)}`);
                }

                const assunto = `Cutucada: ${project.nome} (faltam ${diasTexto} para a reunião)`;
                const filaItem = enfileirarEmail({
                    projeto: project.slug,
                    assunto,
                    corpo: linhas.join("\n"),
                    agora,
                });

                setCicloEstado(store, project.slug, ciclo.cicloId, {
                    cutucadaEm: agora.toISOString(),
                });
                mudouStore = true;
                acoes.push({
                    slug: project.slug,
                    tipo: "cutucada",
                    cicloId: ciclo.cicloId,
                    itemFilaId: filaItem.id,
                    assunto,
                });
            }

            // 2. Pré-reunião na véspera (reunião é amanhã)
            if (ciclo.diasAteReuniao === 1 && estadoCiclo.preReuniaoEm === undefined) {
                const logs = lerLogsNoIntervalo(
                    project.slug,
                    formatLocalYmd(ciclo.inicioPosReuniao),
                    formatLocalYmd(agora),
                );
                const titulosLog = logs.flatMap((l) => l.titulos);

                const linhas: string[] = [
                    `Amanhã (${ciclo.proximaReuniaoYmd}) tem reunião de ${project.nome}.`,
                    "",
                    `Feito — commits desde ${ciclo.ultimaReuniaoYmd}:`,
                ];

                if (gitRes.commits.length === 0) {
                    linhas.push("- (nenhum commit registrado)");
                } else {
                    for (const c of gitRes.commits) {
                        linhas.push(`- ${c.hash} (${c.data.slice(0, 10)}): ${c.mensagem}`);
                    }
                }

                linhas.push("", "Feito — entradas no log:");
                if (titulosLog.length === 0) {
                    linhas.push("- (nenhuma entrada de log registrada)");
                } else {
                    for (const t of titulosLog) {
                        const quando = t.hora !== undefined ? `${t.data} ${t.hora}` : t.data;
                        linhas.push(`- [${quando}] ${t.titulo}`);
                    }
                }

                if (roadmapConteudo !== null) {
                    const { feitos, faltam } = extrairCheckboxesRoadmap(roadmapConteudo);
                    if (feitos.length > 0) {
                        linhas.push("", "Concluído no roadmap:");
                        for (const item of feitos) {
                            linhas.push(`- [x] ${item}`);
                        }
                    }
                    linhas.push("", "Falta no roadmap:");
                    if (faltam.length === 0) {
                        linhas.push("- (nenhum item pendente no roadmap)");
                    } else {
                        for (const item of faltam) {
                            linhas.push(`- [ ] ${item}`);
                        }
                    }
                    linhas.push("", `Roadmap: ${obsidianLink(roadmapRel)}`);
                }

                const assunto = `Amanhã tem reunião: ${project.nome} (feito / falta)`;
                const filaItem = enfileirarEmail({
                    projeto: project.slug,
                    assunto,
                    corpo: linhas.join("\n"),
                    agora,
                });

                setCicloEstado(store, project.slug, ciclo.cicloId, {
                    preReuniaoEm: agora.toISOString(),
                });
                mudouStore = true;
                acoes.push({
                    slug: project.slug,
                    tipo: "pre-reuniao",
                    cicloId: ciclo.cicloId,
                    itemFilaId: filaItem.id,
                    assunto,
                });
            }
        }

        if (mudouStore) {
            writeRitualStore(store);
        }

        return acoes;
    });
}
