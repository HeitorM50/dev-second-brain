import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { commitVault } from "./git.js";
import { withLockSync } from "./lock.js";
import { brainHome } from "./paths.js";
import { listProjects } from "./projects.js";

/**
 * Mesma trava usada por `caixa.ts` ao aplicar itens em `pendencias.md`.
 * Compartilhar o nome `"caixa"` garante exclusão mútua entre o plugin (via CLI)
 * e a automação da caixa do celular.
 */
export const PENDENCIAS_LOCK_NAME = "caixa";

export type PendenciaItem = {
    id: string;
    texto: string;
    feito: boolean;
    prazo: string | null;
    hora: string | null;
    criadaEm: string | null;
};

export type PendenciaCategoria = {
    nome: string;
    itens: PendenciaItem[];
};

export type PendenciaLocalizada = PendenciaItem & {
    categoria: string;
    lineIndex: number;
};

export type AdicionarPendenciaInput = {
    categoria: string;
    texto: string;
    prazo?: string | undefined;
    hora?: string | undefined;
};

const PENDENCIA_LINE_RE = /^(\s*-\s+)\[([ xX])\]\s+(.+)$/;
const DATE_MARKER_ISO_RE = /\(\s*📅\uFE0F?\s*(\d{4}-\d{2}-\d{2})(?:\s+(\d{2}:\d{2}))?\s*\)/;
const DATE_MARKER_DMY_RE = /\(\s*📅\uFE0F?\s*(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{2}:\d{2}))?\s*\)/;
const DATE_MARKER_DM_RE = /\(\s*📅\uFE0F?\s*(\d{1,2})\/(\d{1,2})(?:\s+(\d{2}:\d{2}))?\s*\)/;
const DATE_MARKER_BARE_ISO_RE = /(?:^|\s)📅\uFE0F?\s*(\d{4}-\d{2}-\d{2})(?:\s+(\d{2}:\d{2}))?(?=\s|$)/;
const CREATED_MARKER_RE = /\s*➕\uFE0F?\s*(\d{4}-\d{2}-\d{2})(?=\s|$)/g;
const DONE_MARKER_RE = /\s*✅\uFE0F?\s*(\d{4}-\d{2}-\d{2})(?=\s|$)/g;

/** Caminho de `<BRAIN_HOME>/pendencias.md`. */
export function pendenciasPath(): string {
    return join(brainHome(), "pendencias.md");
}

/** Valida uma data real no formato `AAAA-MM-DD`. */
export function isValidIsoDate(value: string): boolean {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    if (match === null) {
        return false;
    }
    const year = Number.parseInt(match[1] ?? "", 10);
    const month = Number.parseInt(match[2] ?? "", 10);
    const day = Number.parseInt(match[3] ?? "", 10);
    if (month < 1 || month > 12 || day < 1 || day > 31) {
        return false;
    }
    const d = new Date(Date.UTC(year, month - 1, day));
    return (
        d.getUTCFullYear() === year
        && d.getUTCMonth() === month - 1
        && d.getUTCDate() === day
    );
}

/** Valida um horário no formato `HH:MM` (00:00 a 23:59). */
export function isValidHora(value: string): boolean {
    return /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
}

/** Formata um `Date` para `AAAA-MM-DD` no fuso local. */
export function formatLocalIsoDate(date: Date): string {
    const y = String(date.getFullYear()).padStart(4, "0");
    const m = String(date.getMonth() + 1).padStart(2, "0");
    const d = String(date.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
}

/** Converte `AAAA-MM-DD` em `dd/mm`. */
export function formatDataCurta(isoDate: string): string {
    const [, month, day] = isoDate.split("-");
    return `${day}/${month}`;
}

/** Converte `AAAA-MM-DD` em `dd/mm/AAAA` (preservando o ano). */
export function formatDataCompleta(isoDate: string): string {
    const [year, month, day] = isoDate.split("-");
    return `${day}/${month}/${year}`;
}

function resolveDayMonthClosest(day: number, month: number, referencia: Date): string | null {
    const refYear = referencia.getFullYear();
    const refStartMs = new Date(refYear, referencia.getMonth(), referencia.getDate()).getTime();

    let bestIso: string | null = null;
    let bestDiff = Number.POSITIVE_INFINITY;

    for (const year of [refYear - 1, refYear, refYear + 1]) {
        const iso = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
        if (!isValidIsoDate(iso)) {
            continue;
        }
        const candMs = new Date(year, month - 1, day).getTime();
        const diff = Math.abs(candMs - refStartMs);
        if (diff < bestDiff) {
            bestDiff = diff;
            bestIso = iso;
        }
    }

    return bestIso;
}

function writeAtomic(targetPath: string, content: string): void {
    const dir = dirname(targetPath);
    mkdirSync(dir, { recursive: true });

    const tmpPath = join(
        dir,
        `.pendencias.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`,
    );

    try {
        writeFileSync(tmpPath, content, "utf-8");
        renameSync(tmpPath, targetPath);
    } catch (error) {
        if (existsSync(tmpPath)) {
            try {
                unlinkSync(tmpPath);
            } catch {
                // ignora falha de limpeza
            }
        }
        throw error;
    }
}

function normalizeSpace(text: string): string {
    return text.trim().replace(/\s+/g, " ");
}

function normalizeCategoriaKey(nome: string): string {
    return normalizeSpace(nome).toLowerCase();
}

function resumoCommit(texto: string): string {
    const clean = normalizeSpace(texto);
    return clean.length > 50 ? `${clean.slice(0, 47)}...` : clean;
}

/**
 * Hash estável de 16 caracteres hex baseado na categoria e no texto limpo (sem marcadores).
 * Quando há duplicatas na mesma categoria, `ocorrencia` (1, 2, ...) acrescenta um sufixo de
 * ordem para que cada linha tenha um ID distinto sem alterar o ID da primeira ocorrência.
 */
export function computePendenciaId(
    categoria: string,
    textoLimpo: string,
    ocorrencia = 0,
): string {
    const normCategoria = normalizeCategoriaKey(categoria);
    const normTexto = normalizeSpace(textoLimpo);
    const sufixo = ocorrencia > 0 ? `#${ocorrencia + 1}` : "";
    return createHash("sha256")
        .update(`${normCategoria}\n${normTexto}${sufixo}`, "utf-8")
        .digest("hex")
        .slice(0, 16);
}

/**
 * Formata uma linha de nova pendência com prazo opcional `(📅 dd/mm/AAAA[ HH:MM])`
 * e marcador de criação `➕ AAAA-MM-DD` (convenção do plugin Tasks do Obsidian).
 */
export function formatPendenciaLine(
    titulo: string,
    data?: string,
    hora?: string,
    criadaEm: string = formatLocalIsoDate(new Date()),
): string {
    const cleanTitle = normalizeSpace(titulo);
    const parts = [`- [ ] ${cleanTitle}`];
    if (data !== undefined) {
        const completa = formatDataCompleta(data);
        const sufixoHora = hora !== undefined ? ` ${hora}` : "";
        parts.push(`(📅 ${completa}${sufixoHora})`);
    }
    parts.push(`➕ ${criadaEm}`);
    return parts.join(" ");
}

/**
 * Extrai texto limpo, prazo, hora e data de criação do corpo de uma tarefa de `pendencias.md`.
 * Retira os marcadores `(📅 ...)`, `➕ AAAA-MM-DD` e `✅ AAAA-MM-DD` para não vazarem na exibição.
 */
export function parsePendenciaBody(
    body: string,
    referencia: Date = new Date(),
): {
    texto: string;
    prazo: string | null;
    hora: string | null;
    criadaEm: string | null;
} {
    let working = body.trim();
    let prazo: string | null = null;
    let hora: string | null = null;
    let criadaEm: string | null = null;

    // 1. Retira marcador de conclusão (✅ AAAA-MM-DD)
    working = working.replace(DONE_MARKER_RE, (full, datePart: string) =>
        isValidIsoDate(datePart) ? " " : full,
    );

    // 2. Extrai e retira marcador de criação (➕ AAAA-MM-DD)
    working = working.replace(CREATED_MARKER_RE, (full, datePart: string) => {
        if (isValidIsoDate(datePart)) {
            if (criadaEm === null) {
                criadaEm = datePart;
            }
            return " ";
        }
        return full;
    });

    // 3. Extrai e retira marcador de prazo — parentesado (padrão do motor) ou solto (Tasks)
    const isoMatch = DATE_MARKER_ISO_RE.exec(working);
    const dmyMatch = isoMatch === null ? DATE_MARKER_DMY_RE.exec(working) : null;
    const dmMatch = isoMatch === null && dmyMatch === null ? DATE_MARKER_DM_RE.exec(working) : null;
    const bareIsoMatch =
        isoMatch === null && dmyMatch === null && dmMatch === null
            ? DATE_MARKER_BARE_ISO_RE.exec(working)
            : null;

    if (isoMatch !== null) {
        const candidate = isoMatch[1] ?? "";
        if (isValidIsoDate(candidate)) {
            prazo = candidate;
            hora = isoMatch[2] !== undefined && isValidHora(isoMatch[2]) ? isoMatch[2] : null;
            working = working.replace(DATE_MARKER_ISO_RE, " ");
        }
    } else if (dmyMatch !== null) {
        const day = String(Number.parseInt(dmyMatch[1] ?? "", 10)).padStart(2, "0");
        const month = String(Number.parseInt(dmyMatch[2] ?? "", 10)).padStart(2, "0");
        const year = dmyMatch[3] ?? "";
        const candidate = `${year}-${month}-${day}`;
        if (isValidIsoDate(candidate)) {
            prazo = candidate;
            hora = dmyMatch[4] !== undefined && isValidHora(dmyMatch[4]) ? dmyMatch[4] : null;
            working = working.replace(DATE_MARKER_DMY_RE, " ");
        }
    } else if (dmMatch !== null) {
        const day = Number.parseInt(dmMatch[1] ?? "", 10);
        const month = Number.parseInt(dmMatch[2] ?? "", 10);
        const resolved = resolveDayMonthClosest(day, month, referencia);
        if (resolved !== null) {
            prazo = resolved;
            hora = dmMatch[3] !== undefined && isValidHora(dmMatch[3]) ? dmMatch[3] : null;
            working = working.replace(DATE_MARKER_DM_RE, " ");
        }
    } else if (bareIsoMatch !== null) {
        const candidate = bareIsoMatch[1] ?? "";
        if (isValidIsoDate(candidate)) {
            prazo = candidate;
            hora =
                bareIsoMatch[2] !== undefined && isValidHora(bareIsoMatch[2])
                    ? bareIsoMatch[2]
                    : null;
            working = working.replace(DATE_MARKER_BARE_ISO_RE, " ");
        }
    }

    const texto = normalizeSpace(working);
    return {
        texto: texto.length > 0 ? texto : body.trim(),
        prazo,
        hora,
        criadaEm,
    };
}

function splitMarkdownLines(content: string): string[] {
    const normalized = content.replace(/\r\n/g, "\n");
    const lines = normalized.split("\n");
    if (normalized.endsWith("\n") && lines[lines.length - 1] === "") {
        lines.pop();
    }
    return lines;
}

/**
 * Analisa `pendencias.md` preservando o índice de cada linha e contando duplicatas sobre
 * TODOS os itens (abertos e concluídos) para que o ID não mude quando `--todas` varia.
 */
export function parsePendenciasDetalhadas(
    content: string,
    referencia: Date = new Date(),
): {
    lines: string[];
    itens: PendenciaLocalizada[];
    ordemCategorias: string[];
} {
    const lines = splitMarkdownLines(content);
    const itens: PendenciaLocalizada[] = [];
    const ordemCategorias: string[] = [];
    const categoriaPorChave = new Map<string, string>();
    const ocorrencias = new Map<string, number>();

    const registrarCategoria = (nome: string): string => {
        const chave = normalizeCategoriaKey(nome);
        const existente = categoriaPorChave.get(chave);
        if (existente !== undefined) {
            return existente;
        }
        const limpo = normalizeSpace(nome);
        categoriaPorChave.set(chave, limpo);
        ordemCategorias.push(limpo);
        return limpo;
    };

    let currentCategoria = "Pessoal";
    let inHtmlComment = false;

    for (let i = 0; i < lines.length; i++) {
        const rawLine = lines[i] ?? "";
        const trimmed = rawLine.trim();

        if (inHtmlComment) {
            if (trimmed.includes("-->")) {
                inHtmlComment = false;
            }
            continue;
        }
        if (trimmed.startsWith("<!--")) {
            if (!trimmed.includes("-->")) {
                inHtmlComment = true;
            }
            continue;
        }

        const headingMatch = /^##\s+(.+?)\s*$/.exec(trimmed);
        if (headingMatch !== null) {
            currentCategoria = registrarCategoria(headingMatch[1] ?? "Pessoal");
            continue;
        }

        const itemMatch = PENDENCIA_LINE_RE.exec(rawLine);
        if (itemMatch === null) {
            continue;
        }

        const checkChar = itemMatch[2] ?? " ";
        const rawBody = (itemMatch[3] ?? "").trim();
        if (rawBody.length === 0) {
            continue;
        }

        const categoria = registrarCategoria(currentCategoria);
        const parsed = parsePendenciaBody(rawBody, referencia);
        const dupKey = `${normalizeCategoriaKey(categoria)}\n${normalizeSpace(parsed.texto)}`;
        const count = ocorrencias.get(dupKey) ?? 0;
        ocorrencias.set(dupKey, count + 1);

        itens.push({
            id: computePendenciaId(categoria, parsed.texto, count),
            texto: parsed.texto,
            feito: checkChar.toLowerCase() === "x",
            prazo: parsed.prazo,
            hora: parsed.hora,
            criadaEm: parsed.criadaEm,
            categoria,
            lineIndex: i,
        });
    }

    return { lines, itens, ordemCategorias };
}

/**
 * Agrupa o conteúdo de `pendencias.md` por categoria na ordem em que aparece no arquivo.
 * Itens antes de qualquer `##` vão para `"Pessoal"`. Por padrão retorna apenas abertas;
 * com `todas: true`, inclui concluídas.
 */
export function parsePendenciasMarkdown(
    content: string,
    opts: { todas?: boolean; referencia?: Date } = {},
): PendenciaCategoria[] {
    const todas = opts.todas ?? false;
    const referencia = opts.referencia ?? new Date();
    const { itens, ordemCategorias } = parsePendenciasDetalhadas(content, referencia);

    const porCategoria = new Map<string, PendenciaItem[]>();
    for (const nome of ordemCategorias) {
        porCategoria.set(nome, []);
    }

    for (const item of itens) {
        if (!todas && item.feito) {
            continue;
        }
        const lista = porCategoria.get(item.categoria);
        if (lista !== undefined) {
            lista.push({
                id: item.id,
                texto: item.texto,
                feito: item.feito,
                prazo: item.prazo,
                hora: item.hora,
                criadaEm: item.criadaEm,
            });
        }
    }

    const categorias: PendenciaCategoria[] = [];
    for (const nome of ordemCategorias) {
        const lista = porCategoria.get(nome) ?? [];
        if (lista.length > 0) {
            categorias.push({ nome, itens: lista });
        }
    }
    return categorias;
}

/** Lê `pendencias.md` do vault e devolve as categorias com seus itens. */
export function listarPendencias(
    opts: { todas?: boolean; referencia?: Date } = {},
): PendenciaCategoria[] {
    const file = pendenciasPath();
    if (!existsSync(file)) {
        return [];
    }
    const content = readFileSync(file, "utf-8");
    return parsePendenciasMarkdown(content, opts);
}

/**
 * Diz se a categoria é de um projeto pausado ou arquivado. O prazo dela deixa de ser cobrado em
 * "Hoje" e no foco; `brain pendencias` continua mostrando tudo.
 */
export function categoriaCalada(): (categoria: string) => boolean {
    const calados = new Set(
        listProjects().filter((p) => p.status !== "ativo")
            .flatMap((p) => [normalizeCategoriaKey(p.slug), normalizeCategoriaKey(p.nome)]),
    );
    return (categoria) => calados.has(normalizeCategoriaKey(categoria));
}

function matchesSectionHeading(line: string, sectionName: string): boolean {
    const match = /^##\s+(.+?)\s*$/.exec(line);
    if (match === null) {
        return false;
    }
    const heading = match[1] ?? "";
    if (normalizeCategoriaKey(sectionName) === "pessoal") {
        return normalizeCategoriaKey(heading) === "pessoal";
    }
    return normalizeSpace(heading) === normalizeSpace(sectionName);
}

/**
 * Acrescenta `line` à seção `## <secao>` de `pendencias.md` (criando a seção se não existir).
 * Devolve o novo conteúdo e o índice da linha onde o item ficou.
 */
export function inserirLinhaPendencia(
    existing: string,
    secao: string,
    line: string,
    opts: { evitarDuplicataExata?: boolean } = {},
): { content: string; lineIndex: number } {
    const evitarDuplicata = opts.evitarDuplicataExata ?? true;
    const base = existing.trim().length === 0 ? "# Pendências\n\n" : existing.replace(/\r\n/g, "\n");
    const lines = splitMarkdownLines(base);

    const sectionIdx = lines.findIndex((l) => matchesSectionHeading(l, secao));
    if (sectionIdx === -1) {
        const prefix = lines.length > 0 && lines[lines.length - 1] !== "" ? [...lines, ""] : [...lines];
        const nextLines = [...prefix, `## ${secao}`, "", line];
        return {
            content: `${nextLines.join("\n")}\n`,
            lineIndex: nextLines.length - 1,
        };
    }

    let nextHeadingIdx = lines.length;
    for (let i = sectionIdx + 1; i < lines.length; i++) {
        if (/^##\s+/.test(lines[i] ?? "")) {
            nextHeadingIdx = i;
            break;
        }
    }

    if (evitarDuplicata) {
        for (let i = sectionIdx + 1; i < nextHeadingIdx; i++) {
            if ((lines[i] ?? "").trim() === line.trim()) {
                return { content: `${lines.join("\n")}\n`, lineIndex: i };
            }
        }
    }

    // Insere logo após a última linha não vazia da seção
    let insertIdx = nextHeadingIdx;
    while (insertIdx > sectionIdx + 1 && (lines[insertIdx - 1] ?? "").trim() === "") {
        insertIdx--;
    }

    const updated = [...lines];
    let finalLineIdx: number;
    if (insertIdx === sectionIdx + 1) {
        // Seção ainda vazia (só cabeçalho): coloca linha em branco antes do item
        updated.splice(insertIdx, 0, "", line);
        finalLineIdx = insertIdx + 1;
        if (nextHeadingIdx < lines.length && (updated[insertIdx + 2] ?? "").trim() !== "") {
            updated.splice(insertIdx + 2, 0, "");
        }
    } else {
        updated.splice(insertIdx, 0, line);
        finalLineIdx = insertIdx;
    }

    return {
        content: `${updated.join("\n")}\n`,
        lineIndex: finalLineIdx,
    };
}

/**
 * Compatível com `caixa.ts`: acrescenta `line` à seção `## <secao>` evitando duplicata exata.
 */
export function appendPendenciaToMarkdown(
    existing: string,
    secao: string,
    line: string,
): string {
    return inserirLinhaPendencia(existing, secao, line, { evitarDuplicataExata: true }).content;
}

/**
 * Adiciona uma nova pendência em `pendencias.md` (criando a seção se não existir),
 * grava de forma atômica sob a trava compartilhada com `caixa.ts` e faz commit no vault.
 */
export function adicionarPendencia(
    input: AdicionarPendenciaInput,
    referencia: Date = new Date(),
): PendenciaItem {
    const categoria = normalizeSpace(input.categoria);
    const texto = normalizeSpace(input.texto);

    if (categoria.length === 0) {
        throw new Error('Categoria não pode ser vazia.');
    }
    if (texto.length === 0) {
        throw new Error('Texto da pendência não pode ser vazio.');
    }
    if (input.prazo !== undefined && !isValidIsoDate(input.prazo)) {
        throw new Error(`Prazo inválido "${input.prazo}": use o formato AAAA-MM-DD.`);
    }
    if (input.hora !== undefined) {
        if (input.prazo === undefined) {
            throw new Error("Não é possível informar --hora sem --prazo.");
        }
        if (!isValidHora(input.hora)) {
            throw new Error(`Hora inválida "${input.hora}": use o formato HH:MM.`);
        }
    }

    return withLockSync(PENDENCIAS_LOCK_NAME, () => {
        const pPath = pendenciasPath();
        const existing = existsSync(pPath) ? readFileSync(pPath, "utf-8") : "";
        const criadaEm = formatLocalIsoDate(referencia);
        const line = formatPendenciaLine(texto, input.prazo, input.hora, criadaEm);

        const { content, lineIndex } = inserirLinhaPendencia(existing, categoria, line, {
            evitarDuplicataExata: false,
        });

        writeAtomic(pPath, content);
        commitVault(`pendencias: adiciona ${resumoCommit(texto)}`);

        const parsed = parsePendenciasDetalhadas(content, referencia);
        const created = parsed.itens.find((item) => item.lineIndex === lineIndex);
        if (created === undefined) {
            throw new Error("Falha interna ao localizar a pendência recém-adicionada.");
        }

        return {
            id: created.id,
            texto: created.texto,
            feito: created.feito,
            prazo: created.prazo,
            hora: created.hora,
            criadaEm: created.criadaEm,
        };
    });
}

function hasValidDoneMarker(line: string): boolean {
    const matches = line.matchAll(DONE_MARKER_RE);
    for (const match of matches) {
        if (match[1] !== undefined && isValidIsoDate(match[1])) {
            return true;
        }
    }
    return false;
}

/**
 * Marca a pendência `id` como concluída (`- [x]` e marcador `✅ AAAA-MM-DD`).
 * Devolve o item atualizado ou `null` se o ID não existir.
 */
export function concluirPendencia(
    id: string,
    referencia: Date = new Date(),
): PendenciaItem | null {
    const targetId = id.trim();
    if (targetId.length === 0) {
        return null;
    }

    return withLockSync(PENDENCIAS_LOCK_NAME, () => {
        const pPath = pendenciasPath();
        if (!existsSync(pPath)) {
            return null;
        }

        const original = readFileSync(pPath, "utf-8");
        const parsed = parsePendenciasDetalhadas(original, referencia);
        const target = parsed.itens.find((item) => item.id === targetId);
        if (target === undefined) {
            return null;
        }

        const updatedLines = [...parsed.lines];
        let line = updatedLines[target.lineIndex] ?? "";
        line = line.replace(/^(\s*-\s+)\[[ xX]\](\s+)/, "$1[x]$2");
        if (!hasValidDoneMarker(line)) {
            line = `${line.trimEnd()} ✅ ${formatLocalIsoDate(referencia)}`;
        }
        updatedLines[target.lineIndex] = line;

        const updatedContent = `${updatedLines.join("\n")}\n`;
        if (updatedContent !== original) {
            writeAtomic(pPath, updatedContent);
            commitVault(`pendencias: conclui ${resumoCommit(target.texto)}`);
        }

        return {
            id: target.id,
            texto: target.texto,
            feito: true,
            prazo: target.prazo,
            hora: target.hora,
            criadaEm: target.criadaEm,
        };
    });
}

/**
 * Remove a linha da pendência `id` de `pendencias.md`.
 * Devolve `true` se removeu ou `false` se o ID não existir.
 */
export function removerPendencia(
    id: string,
    referencia: Date = new Date(),
): boolean {
    const targetId = id.trim();
    if (targetId.length === 0) {
        return false;
    }

    return withLockSync(PENDENCIAS_LOCK_NAME, () => {
        const pPath = pendenciasPath();
        if (!existsSync(pPath)) {
            return false;
        }

        const original = readFileSync(pPath, "utf-8");
        const parsed = parsePendenciasDetalhadas(original, referencia);
        const target = parsed.itens.find((item) => item.id === targetId);
        if (target === undefined) {
            return false;
        }

        const updatedLines = [...parsed.lines];
        updatedLines.splice(target.lineIndex, 1);
        const updatedContent = updatedLines.length > 0 ? `${updatedLines.join("\n")}\n` : "";

        writeAtomic(pPath, updatedContent);
        commitVault(`pendencias: remove ${resumoCommit(target.texto)}`);
        return true;
    });
}
