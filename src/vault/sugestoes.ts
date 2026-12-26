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
import { esfriando, ultimaAtividade } from "./atividade.js";
import { pendenciasPath } from "./caixa.js";
import { readEstado } from "./estado.js";
import { parsePendenciaBody, parsePendenciasDetalhadas } from "./pendencias.js";
import { formatLocalYmd } from "./fila.js";
import { parseVaultFrontmatter } from "./frontmatter.js";
import { commitVault } from "./git.js";
import { withLockSync } from "./lock.js";
import { renderSection } from "./painel.js";
import { internalDir, projectDir } from "./paths.js";
import { getProject, isRitmoLivre, listProjects, type Project } from "./projects.js";

export const MAX_SUGESTOES = 3;
export const RETENCAO_SEMANAS = 4;
const RETENCAO_DIAS = RETENCAO_SEMANAS * 7;
const MS_PER_DAY = 86_400_000;
const MAX_DECISOES_CONTEXTO = 15;
/** As sugestões são semanais: passados 10 dias, a rodada falhou e o texto já não descreve o projeto. */
const VALIDADE_PAINEL_DIAS = 10;
const MAX_LOGS_CONTEXTO = 20;

const BLOCK_DATE_HEADER_RE = /^##\s+(\d{4}-\d{2}-\d{2})\b/;
const ITEM_BOLD_RE = /^-\s+\*\*(.+?)\*\*\s+[—–-]\s+(.+)$/;
const ITEM_PLAIN_RE = /^-\s+(.+)$/;
const LOG_FILE_RE = /^(\d{4}-\d{2}-\d{2})\.md$/;
const LOG_ENTRY_HEADER_RE = /^##\s+(\d{2}:\d{2})\s+·\s+(.+)$/;
const LOG_GENERIC_HEADER_RE = /^##\s+(.+)$/;
const PENDENCIA_UNCHECKED_RE = /^\s*-\s+\[\s\]\s+(.+)$/;

export type SugestaoItem = {
    texto: string;
    porque: string;
    /** Pendência aberta que a sugestão resolve, copiada da lista. Concluída, a sugestão some do painel. */
    pendencia?: string;
};

export type BlocoSugestoes = {
    data: string;
    itens: SugestaoItem[];
};

export type SalvarSugestoesResultado = {
    path: string;
    data: string;
    semanaIso: string;
    salvas: SugestaoItem[];
    podados: number;
};

/** Caminho absoluto de `projetos/<slug>/sugestoes.md`. */
export function sugestoesPath(slug: string): string {
    return join(projectDir(slug), "sugestoes.md");
}

function parseLocalYmd(ymd: string): Date | null {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
    if (match === null) {
        return null;
    }
    const year = Number.parseInt(match[1] ?? "", 10);
    const month = Number.parseInt(match[2] ?? "", 10);
    const day = Number.parseInt(match[3] ?? "", 10);
    const date = new Date(year, month - 1, day, 0, 0, 0, 0);
    if (
        Number.isNaN(date.getTime())
        || date.getFullYear() !== year
        || date.getMonth() !== month - 1
        || date.getDate() !== day
    ) {
        return null;
    }
    return date;
}

/** Calcula a chave de semana ISO (`AAAA-Www`) para a data local informada. */
export function isoWeekKey(date: Date): string {
    const utc = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
    const dayNum = utc.getUTCDay() || 7;
    utc.setUTCDate(utc.getUTCDate() + 4 - dayNum);
    const isoYear = utc.getUTCFullYear();
    const yearStart = new Date(Date.UTC(isoYear, 0, 1));
    const weekNum = Math.ceil(((utc.getTime() - yearStart.getTime()) / MS_PER_DAY + 1) / 7);
    return `${String(isoYear).padStart(4, "0")}-W${String(weekNum).padStart(2, "0")}`;
}

function diffDaysLocal(fromYmd: string, toDate: Date): number | null {
    const from = parseLocalYmd(fromYmd);
    if (from === null) {
        return null;
    }
    const utcFrom = Date.UTC(from.getFullYear(), from.getMonth(), from.getDate());
    const utcTo = Date.UTC(toDate.getFullYear(), toDate.getMonth(), toDate.getDate());
    return Math.round((utcTo - utcFrom) / MS_PER_DAY);
}

function normalizeInlineText(raw: string): string {
    return raw.replace(/\r?\n/g, " ").replace(/\s+/g, " ").trim();
}

export function neutralizarDelimitadoresNaoConfiaveis(conteudo: string): string {
    return conteudo
        .replace(/<\/dados_nao_confiaveis\s*>/gi, "&lt;/dados_nao_confiaveis&gt;")
        .replace(/<dados_nao_confiaveis\b([^>]*)>/gi, "&lt;dados_nao_confiaveis$1&gt;")
        .replace(/<dados_nao_confiaveis\b/gi, "&lt;dados_nao_confiaveis");
}

function envolverDadosNaoConfiaveis(origem: string, conteudo: string): string {
    const seguro = neutralizarDelimitadoresNaoConfiaveis(conteudo.trim());
    return `<dados_nao_confiaveis origem="${origem}">\n${seguro}\n</dados_nao_confiaveis>`;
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

/** Faz parse de `projetos/<slug>/sugestoes.md` em blocos datados. */
export function parseSugestoesMarkdown(markdown: string): BlocoSugestoes[] {
    const blocos: BlocoSugestoes[] = [];
    let atual: BlocoSugestoes | null = null;

    for (const rawLine of markdown.split(/\r?\n/)) {
        const trimmed = rawLine.trim();
        const headerMatch = BLOCK_DATE_HEADER_RE.exec(trimmed);
        if (headerMatch !== null) {
            const data = headerMatch[1] ?? "";
            if (parseLocalYmd(data) !== null) {
                atual = { data, itens: [] };
                blocos.push(atual);
            } else {
                atual = null;
            }
            continue;
        }

        if (atual === null || trimmed.length === 0) {
            continue;
        }

        const boldMatch = ITEM_BOLD_RE.exec(trimmed);
        if (boldMatch !== null) {
            const texto = (boldMatch[1] ?? "").trim();
            const porque = (boldMatch[2] ?? "").trim();
            if (texto.length > 0) {
                atual.itens.push({ texto, porque });
            }
            continue;
        }

        const plainMatch = ITEM_PLAIN_RE.exec(trimmed);
        if (plainMatch !== null) {
            const texto = (plainMatch[1] ?? "").trim();
            if (texto.length > 0) {
                atual.itens.push({ texto, porque: "" });
            }
        }
    }

    return blocos;
}

function formatSugestoesMarkdown(nomeProjeto: string, blocos: BlocoSugestoes[]): string {
    const lines: string[] = [`# Sugestões — ${nomeProjeto}`, ""];

    for (const bloco of blocos) {
        lines.push(`## ${bloco.data}`, "");
        for (const item of bloco.itens) {
            const texto = normalizeInlineText(item.texto);
            const porque = normalizeInlineText(item.porque);
            if (porque.length > 0) {
                lines.push(`- **${texto}** — ${porque}`);
            } else {
                lines.push(`- **${texto}**`);
            }
        }
        lines.push("");
    }

    return `${lines.join("\n").trimEnd()}\n`;
}

/** Lê os blocos de sugestões já gravados em `projetos/<slug>/sugestoes.md`. */
export function lerSugestoes(slug: string): BlocoSugestoes[] {
    const file = sugestoesPath(slug);
    if (!existsSync(file)) {
        return [];
    }
    return parseSugestoesMarkdown(readFileSync(file, "utf-8"));
}

/**
 * Retorna `true` se o projeto `<slug>` está ativo e ainda não recebeu sugestões na semana ISO
 * de `agora`.
 */
export function precisaSugestoes(slug: string, agora = new Date()): boolean {
    const project = getProject(slug);
    if (project === null || project.status !== "ativo") {
        return false;
    }

    const semanaAtual = isoWeekKey(agora);
    const blocos = lerSugestoes(project.slug);
    for (const bloco of blocos) {
        if (bloco.itens.length === 0) {
            continue;
        }
        const dataBloco = parseLocalYmd(bloco.data);
        if (dataBloco !== null && isoWeekKey(dataBloco) === semanaAtual) {
            return false;
        }
    }

    return true;
}

/** Lista projetos ativos que ainda não receberam sugestões na semana ISO de `agora`. */
export function projetosQuePrecisamSugestoes(agora = new Date()): Project[] {
    // Projetos de ritmo livre (descobertos sozinhos) não recebem sugestões: cada uma é
    // uma chamada de LLM, e repo aberto uma vez não justifica esse custo toda semana.
    return listProjects().filter(
        (p) => p.status === "ativo" && !isRitmoLivre(p) && precisaSugestoes(p.slug, agora),
    );
}

function normalizeSectionKey(value: string): string {
    return value
        .trim()
        .toLowerCase()
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "");
}

function lerPendenciasAbertasDoProjeto(project: Project): string[] {
    const file = pendenciasPath();
    if (!existsSync(file)) {
        return [];
    }

    const targets = new Set<string>([
        normalizeSectionKey(project.slug),
        normalizeSectionKey(project.nome),
    ]);

    const content = readFileSync(file, "utf-8");
    const abertas: string[] = [];
    let inTargetSection = false;

    for (const rawLine of content.split(/\r?\n/)) {
        const headingMatch = /^##\s+(.+?)\s*$/.exec(rawLine.trim());
        if (headingMatch !== null) {
            const heading = headingMatch[1] ?? "";
            inTargetSection = targets.has(normalizeSectionKey(heading));
            continue;
        }

        if (!inTargetSection) {
            continue;
        }

        const itemMatch = PENDENCIA_UNCHECKED_RE.exec(rawLine);
        if (itemMatch !== null) {
            const texto = (itemMatch[1] ?? "").trim();
            if (texto.length > 0) {
                abertas.push(texto);
            }
        }
    }

    return abertas;
}

function extrairTituloNota(filePath: string, fileName: string): string {
    try {
        const content = readFileSync(filePath, "utf-8");
        const { fields, body } = parseVaultFrontmatter(content);
        const fmTitle = fields["title"] ?? fields["titulo"];
        if (typeof fmTitle === "string" && fmTitle.trim().length > 0) {
            return fmTitle.trim();
        }
        for (const rawLine of body.split(/\r?\n/)) {
            const m = /^#\s+(.+)$/.exec(rawLine.trim());
            if (m !== null && m[1] !== undefined && m[1].trim().length > 0) {
                return m[1].trim();
            }
        }
    } catch {
        // usa fallback do nome do arquivo
    }
    return fileName.replace(/\.md$/i, "");
}

function lerUltimasDecisoes(slug: string, limite = MAX_DECISOES_CONTEXTO): string[] {
    const dir = join(projectDir(slug), "decisoes");
    if (!existsSync(dir)) {
        return [];
    }

    type EntryInfo = { nome: string; filePath: string; mtimeMs: number };
    const entries: EntryInfo[] = [];

    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isFile() || !entry.name.endsWith(".md") || entry.name.startsWith(".")) {
            continue;
        }
        const filePath = join(dir, entry.name);
        let mtimeMs = 0;
        try {
            mtimeMs = statSync(filePath).mtimeMs;
        } catch {
            continue;
        }
        entries.push({ nome: entry.name, filePath, mtimeMs });
    }

    entries.sort((a, b) => {
        if (b.mtimeMs !== a.mtimeMs) {
            return b.mtimeMs - a.mtimeMs;
        }
        return b.nome.localeCompare(a.nome);
    });

    return entries.slice(0, limite).map((e) => extrairTituloNota(e.filePath, e.nome));
}

function lerUltimosTitulosLog(slug: string, limite = MAX_LOGS_CONTEXTO): string[] {
    const logDir = join(projectDir(slug), "log");
    if (!existsSync(logDir)) {
        return [];
    }

    const files: { ymd: string; filePath: string }[] = [];
    for (const entry of readdirSync(logDir, { withFileTypes: true })) {
        if (!entry.isFile()) {
            continue;
        }
        const match = LOG_FILE_RE.exec(entry.name);
        if (match === null) {
            continue;
        }
        const ymd = match[1] ?? "";
        if (parseLocalYmd(ymd) !== null) {
            files.push({ ymd, filePath: join(logDir, entry.name) });
        }
    }

    files.sort((a, b) => b.ymd.localeCompare(a.ymd));

    const titulos: string[] = [];
    for (const file of files) {
        if (titulos.length >= limite) {
            break;
        }
        const content = readFileSync(file.filePath, "utf-8");
        const doArquivo: string[] = [];
        for (const rawLine of content.split(/\r?\n/)) {
            const trimmed = rawLine.trim();
            const entryMatch = LOG_ENTRY_HEADER_RE.exec(trimmed);
            if (entryMatch !== null) {
                doArquivo.push(`[${file.ymd} ${entryMatch[1]}] ${(entryMatch[2] ?? "").trim()}`);
                continue;
            }
            const genericMatch = LOG_GENERIC_HEADER_RE.exec(trimmed);
            if (genericMatch !== null) {
                doArquivo.push(`[${file.ymd}] ${(genericMatch[1] ?? "").trim()}`);
            }
        }
        for (let i = doArquivo.length - 1; i >= 0 && titulos.length < limite; i -= 1) {
            const titulo = doArquivo[i];
            if (titulo !== undefined) {
                titulos.push(titulo);
            }
        }
    }

    return titulos;
}

function formatSituacaoEsfriando(project: Project, agora: Date): string {
    const item = esfriando(agora).find((i) => i.project.slug === project.slug);
    if (item !== undefined) {
        const diasStr = item.dias === null ? "sem atividade registrada" : `${item.dias} dia(s)`;
        const statusStr = item.atrasado ? "esfriando (acima do ritmo)" : "dentro do ritmo";
        const linhas = [
            `Status de atividade: ${statusStr}`,
            `Última atividade: ${diasStr}`,
            `Ritmo esperado: a cada ${project.ritmoDias} dia(s)`,
        ];
        if (item.erro !== undefined) {
            linhas.push(`Observação: ${item.erro}`);
        }
        return linhas.join("\n");
    }

    const ativ = ultimaAtividade(project);
    if (ativ.quando === null) {
        return [
            `Status do projeto: ${project.status}`,
            "Última atividade: sem atividade registrada",
            `Ritmo esperado: a cada ${project.ritmoDias} dia(s)`,
            ...(ativ.erro !== undefined ? [`Observação: ${ativ.erro}`] : []),
        ].join("\n");
    }

    const dias = Math.max(0, Math.floor((agora.getTime() - ativ.quando.getTime()) / MS_PER_DAY));
    return [
        `Status do projeto: ${project.status}`,
        `Última atividade: ${dias} dia(s) (fonte: ${ativ.fonte ?? "desconhecida"})`,
        `Ritmo esperado: a cada ${project.ritmoDias} dia(s)`,
    ].join("\n");
}

/**
 * Monta o contexto do projeto para o agente propor de 1 a 3 sugestões concretas.
 * Todo conteúdo vindo do vault/repositório é envolvido em `<dados_nao_confiaveis origem="...">`.
 */
export function contextoSugestoes(slug: string, agora = new Date()): string {
    const project = getProject(slug);
    if (project === null) {
        throw new Error(`Projeto "${slug}" não encontrado.`);
    }

    const estado = readEstado(project.slug);
    const esfriandoTexto = formatSituacaoEsfriando(project, agora);
    const pendencias = lerPendenciasAbertasDoProjeto(project);
    const decisoes = lerUltimasDecisoes(project.slug);
    const logs = lerUltimosTitulosLog(project.slug);

    const lines: string[] = [
        `# Contexto de sugestões — ${project.nome} (${project.slug})`,
        "",
        `- Data: ${formatLocalYmd(agora)} (semana ${isoWeekKey(agora)})`,
        `- Status: ${project.status}`,
        `- Ritmo: ${project.ritmoDias} dia(s)`,
        "",
        "## Situação de atividade (esfriando)",
        "",
        envolverDadosNaoConfiaveis("esfriando", esfriandoTexto),
        "",
        "## Estado atual (estado.md)",
        "",
        estado !== null && estado.trim().length > 0
            ? envolverDadosNaoConfiaveis("estado", estado)
            : "(sem estado.md registrado)",
        "",
        "## Pendências abertas (pendencias.md)",
        "",
        pendencias.length > 0
            ? envolverDadosNaoConfiaveis("pendencias", pendencias.map((p) => `- [ ] ${p}`).join("\n"))
            : "(nenhuma pendência aberta encontrada)",
        "",
        "## Últimas decisões",
        "",
        decisoes.length > 0
            ? envolverDadosNaoConfiaveis("decisoes", decisoes.map((d) => `- ${d}`).join("\n"))
            : "(nenhuma decisão registrada)",
        "",
        "## Últimas entradas de log",
        "",
        logs.length > 0
            ? envolverDadosNaoConfiaveis("log", logs.map((l) => `- ${l}`).join("\n"))
            : "(nenhuma entrada de log registrada)",
    ];

    return `${lines.join("\n").trimEnd()}\n`;
}

function pendenciaDasSugestoesPath(): string {
    return join(internalDir(), "sugestoes-pendencia.json");
}

/** slug → texto da sugestão → pendência que ela resolve. */
function lerPendenciaDasSugestoes(): Record<string, Record<string, string>> {
    try {
        const dados: unknown = JSON.parse(readFileSync(pendenciaDasSugestoesPath(), "utf-8"));
        return typeof dados === "object" && dados !== null ? (dados as Record<string, Record<string, string>>) : {};
    } catch {
        return {};
    }
}

function textosDePendencias(feitas: boolean): Set<string> {
    if (!existsSync(pendenciasPath())) {
        return new Set();
    }
    const { itens } = parsePendenciasDetalhadas(readFileSync(pendenciasPath(), "utf-8"), new Date());
    return new Set(itens.filter((i) => i.feito === feitas).map((i) => i.texto));
}

/** Atualiza a seção `sugestoes` do painel `Início.md` com a primeira sugestão de cada projeto ativo. */
export function atualizarPainelSugestoes(agora = new Date()): void {
    const pendenciaDe = lerPendenciaDasSugestoes();
    const feitas = textosDePendencias(true);
    const ativos = listProjects().filter((p) => p.status === "ativo" && !isRitmoLivre(p));
    const lines: string[] = ["## Sugestões", ""];
    let count = 0;

    for (const project of ativos) {
        const primeira = lerSugestoes(project.slug)
            .filter((b) => (diffDaysLocal(b.data, agora) ?? Infinity) <= VALIDADE_PAINEL_DIAS)
            .flatMap((b) => b.itens)
            .find((item) => !feitas.has(pendenciaDe[project.slug]?.[item.texto] ?? ""));
        if (primeira === undefined) {
            continue;
        }
        const link = `[[projetos/${project.slug}/sugestoes|${project.nome}]]`;
        lines.push(`- ${link} — ${normalizeInlineText(primeira.texto)}`);
        count += 1;
    }

    if (count === 0) {
        lines.push("Nenhuma sugestão atual.");
    }

    renderSection("sugestoes", lines.join("\n"));
}

/**
 * Salva de 1 a 3 sugestões em `projetos/<slug>/sugestoes.md`, podando blocos com mais de 4 semanas,
 * atualiza a seção `sugestoes` do painel e faz `commitVault`.
 */
export function salvarSugestoes(
    slug: string,
    itens: SugestaoItem[],
    agora = new Date(),
): SalvarSugestoesResultado {
    const project = getProject(slug);
    if (project === null) {
        throw new Error(`Projeto "${slug}" não encontrado.`);
    }

    if (!Array.isArray(itens)) {
        throw new Error("Entrada inválida: esperado um array JSON de objetos { texto, porque }.");
    }

    const normalizados: SugestaoItem[] = [];
    const abertas = textosDePendencias(false);
    const ligadas: Record<string, string> = {};
    for (const item of itens) {
        if (typeof item !== "object" || item === null) {
            throw new Error("Cada sugestão deve ser um objeto { texto, porque }.");
        }
        const texto = typeof item.texto === "string" ? normalizeInlineText(item.texto) : "";
        const porque = typeof item.porque === "string" ? normalizeInlineText(item.porque) : "";
        if (texto.length === 0 || porque.length === 0) {
            throw new Error("Cada sugestão deve ter os campos não vazios \"texto\" e \"porque\".");
        }
        normalizados.push({ texto, porque });
        const citada = typeof item.pendencia === "string" ? parsePendenciaBody(item.pendencia).texto : "";
        if (abertas.has(citada)) {
            ligadas[texto] = citada; // só vale pendência que existe de verdade
        }
    }

    if (normalizados.length === 0) {
        throw new Error("Informe pelo menos 1 sugestão (máximo de 3).");
    }

    const salvas = normalizados.slice(0, MAX_SUGESTOES);
    const hojeYmd = formatLocalYmd(agora);
    const semanaIso = isoWeekKey(agora);
    const targetPath = sugestoesPath(project.slug);

    let podados = 0;

    withLockSync("sugestoes", () => {
        const existentes = lerSugestoes(project.slug);
        const semHoje = existentes.filter((b) => b.data !== hojeYmd);
        const combinados: BlocoSugestoes[] = [{ data: hojeYmd, itens: salvas }, ...semHoje];

        const mantidos: BlocoSugestoes[] = [];
        for (const bloco of combinados) {
            const dias = diffDaysLocal(bloco.data, agora);
            if (dias !== null && dias > RETENCAO_DIAS) {
                podados += 1;
                continue;
            }
            mantidos.push(bloco);
        }

        mantidos.sort((a, b) => b.data.localeCompare(a.data));
        writeAtomic(targetPath, formatSugestoesMarkdown(project.nome, mantidos));
        writeAtomic(
            pendenciaDasSugestoesPath(),
            `${JSON.stringify({ ...lerPendenciaDasSugestoes(), [project.slug]: ligadas }, null, 2)}\n`,
        );
    });

    atualizarPainelSugestoes(agora);
    commitVault(`sugestoes(${project.slug}): salva sugestões (${hojeYmd})`);

    return {
        path: targetPath,
        data: hojeYmd,
        semanaIso,
        salvas,
        podados,
    };
}
