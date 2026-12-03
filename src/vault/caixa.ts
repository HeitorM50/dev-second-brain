import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { accessSync, constants as fsConstants, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { recordHealth } from "../health.js";
import { commitVault } from "./git.js";
import { withLockSync } from "./lock.js";
import { brainHome, internalDir } from "./paths.js";
import { listProjects } from "./projects.js";

export type CaixaItem = {
    id: string;
    texto: string;
    quando: string | null;
};

export type CaixaProcessadaEntry = {
    texto: string;
    quando: string | null;
    processadaEm: string;
};

type CaixaStateFile = {
    processadas: Record<string, CaixaProcessadaEntry>;
};

export type AplicarItemInput = {
    id: string;
    projeto: string | null;
    titulo: string;
    data?: string | undefined;
    hora?: string | undefined;
};

export type AplicarResultadoItem = {
    id: string;
    titulo: string;
    secao: string;
    data?: string;
    hora?: string;
    eventId?: string;
    eventoJaExistia?: boolean;
    jaProcessado?: boolean;
    rejeitado?: boolean;
    aviso?: string;
    erroCalendario?: string;
};

export type AplicarResultado = {
    itens: AplicarResultadoItem[];
    avisos: string[];
    erros: string[];
    commitado: boolean;
};

export type PendenciaComData = {
    secao: string;
    titulo: string;
    data: string;
    hora?: string;
};

const ORCA_TIMEOUT_MS = 30_000;

/** Procura um executável pelo nome nas pastas do PATH; devolve o caminho ou `null`. */
function acharNoPath(nome: string, pathVar: string): string | null {
    for (const dir of pathVar.split(delimiter)) {
        if (dir.length === 0) {
            continue;
        }
        const candidato = join(dir, nome);
        try {
            accessSync(candidato, fsConstants.X_OK);
            return candidato;
        } catch {
            // não está nesta pasta (ou não é executável): tenta a próxima
        }
    }
    return null;
}

/**
 * Binário do Orca usado pelo motor. Ordem:
 * 1. `BRAIN_ORCA_BIN` (override explícito, usado nos testes);
 * 2. `ORCA_CLI_COMMAND` (o Orca exporta em algumas sessões);
 * 3. `orca-ide` no PATH: fica em `~/.local/bin` e funciona fora dos terminais do Orca;
 * 4. `orca` no PATH: no Linux, só existe dentro dos terminais do Orca (é um shim), e fora
 *    dele o nome pode ser o leitor de tela do GNOME. Por isso vem depois do `orca-ide`.
 * Se nada for achado, devolve `orca` (o erro ENOENT aparece na seção Saúde).
 */
export function orcaBin(env: NodeJS.ProcessEnv = process.env): string {
    for (const chave of ["BRAIN_ORCA_BIN", "ORCA_CLI_COMMAND"]) {
        const valor = env[chave]?.trim();
        if (valor !== undefined && valor.length > 0) {
            return valor;
        }
    }
    const pathVar = env["PATH"] ?? "";
    return acharNoPath("orca-ide", pathVar) ?? acharNoPath("orca", pathVar) ?? "orca";
}

/** Caminho de `<BRAIN_HOME>/caixa.md`. */
export function caixaPath(): string {
    return join(brainHome(), "caixa.md");
}

/** Caminho de `<BRAIN_HOME>/pendencias.md`. */
export function pendenciasPath(): string {
    return join(brainHome(), "pendencias.md");
}

/** Caminho de `<BRAIN_HOME>/.brain/caixa.json`. */
export function caixaStatePath(): string {
    return join(internalDir(), "caixa.json");
}

/** Caminho de `<BRAIN_HOME>/.brain/eventos.json`. */
export function eventosStatePath(): string {
    return join(internalDir(), "eventos.json");
}

function writeAtomic(targetPath: string, content: string): void {
    const dir = dirname(targetPath);
    mkdirSync(dir, { recursive: true });

    const tmpPath = join(
        dir,
        `.caixa.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`,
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

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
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

/** Hash determinístico de uma linha da caixa baseado no texto normalizado e na data/hora. */
export function computeCaixaId(texto: string, quando: string | null): string {
    const normalizedText = texto.trim().replace(/\s+/g, " ");
    const normalizedQuando = (quando ?? "").trim();
    return createHash("sha256")
        .update(`${normalizedQuando}\n${normalizedText}`, "utf-8")
        .digest("hex")
        .slice(0, 16);
}

const TIMESTAMP_PREFIX_RE = /^(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}:\d{2}))?\s*(?:·|•|\||-)\s*(.+)$/;

/**
 * Analisa as linhas de `caixa.md`.
 * Ignora comentários HTML (inclusive de várias linhas), linhas em branco,
 * títulos markdown (`# ...`) e separadores (`---`).
 * Aceita linhas com ou sem o prefixo `- AAAA-MM-DD HH:MM · `.
 */
export function parseCaixaMarkdown(content: string): CaixaItem[] {
    const items: CaixaItem[] = [];
    const seen = new Set<string>();
    const withoutComments = content.replace(/<!--[\s\S]*?-->/g, "");

    for (const rawLine of withoutComments.split(/\r?\n/)) {
        const trimmed = rawLine.trim();
        if (trimmed.length === 0) {
            continue;
        }
        if (/^#{1,6}\s+/.test(trimmed) || /^[-*_]{3,}$/.test(trimmed)) {
            continue;
        }

        const withoutBullet = trimmed.replace(/^[-*+]\s+/, "").trim();
        if (withoutBullet.length === 0) {
            continue;
        }

        let quando: string | null = null;
        let texto = withoutBullet;

        const match = TIMESTAMP_PREFIX_RE.exec(withoutBullet);
        if (match !== null) {
            const datePart = match[1] ?? "";
            const timePart = match[2];
            const rest = (match[3] ?? "").trim();
            if (isValidIsoDate(datePart) && (timePart === undefined || isValidHora(timePart))) {
                quando = timePart !== undefined ? `${datePart} ${timePart}` : datePart;
                texto = rest;
            }
        }

        const cleanTexto = texto.trim();
        if (cleanTexto.length === 0) {
            continue;
        }

        const id = computeCaixaId(cleanTexto, quando);
        if (seen.has(id)) {
            continue;
        }
        seen.add(id);

        items.push({ id, texto: cleanTexto, quando });
    }

    return items;
}

/** Lê o mapa de linhas já processadas em `.brain/caixa.json`. */
export function readProcessadas(): Record<string, CaixaProcessadaEntry> {
    const file = caixaStatePath();
    if (!existsSync(file)) {
        return {};
    }

    try {
        const parsed = JSON.parse(readFileSync(file, "utf-8")) as unknown;
        if (!isPlainObject(parsed) || !isPlainObject(parsed["processadas"])) {
            return {};
        }

        const out: Record<string, CaixaProcessadaEntry> = {};
        for (const [id, entry] of Object.entries(parsed["processadas"])) {
            if (
                isPlainObject(entry)
                && typeof entry["texto"] === "string"
                && (typeof entry["quando"] === "string" || entry["quando"] === null)
                && typeof entry["processadaEm"] === "string"
            ) {
                out[id] = {
                    texto: entry["texto"],
                    quando: entry["quando"],
                    processadaEm: entry["processadaEm"],
                };
            }
        }
        return out;
    } catch {
        return {};
    }
}

function writeProcessadas(processadas: Record<string, CaixaProcessadaEntry>): void {
    const payload: CaixaStateFile = { processadas };
    writeAtomic(caixaStatePath(), `${JSON.stringify(payload, null, 2)}\n`);
}

/** Lê o mapa `id → eventId` de `.brain/eventos.json`. */
export function readEventos(): Record<string, string> {
    const file = eventosStatePath();
    if (!existsSync(file)) {
        return {};
    }

    try {
        const parsed = JSON.parse(readFileSync(file, "utf-8")) as unknown;
        if (!isPlainObject(parsed)) {
            return {};
        }

        const out: Record<string, string> = {};
        for (const [id, eventId] of Object.entries(parsed)) {
            if (typeof eventId === "string" && eventId.trim().length > 0) {
                out[id] = eventId;
            }
        }
        return out;
    } catch {
        return {};
    }
}

function writeEventos(eventos: Record<string, string>): void {
    writeAtomic(eventosStatePath(), `${JSON.stringify(eventos, null, 2)}\n`);
}

/** Lista entradas de `caixa.md` que ainda não foram processadas. */
export function listarPendentes(): CaixaItem[] {
    const file = caixaPath();
    if (!existsSync(file)) {
        return [];
    }

    const content = readFileSync(file, "utf-8");
    const allItems = parseCaixaMarkdown(content);
    const processadas = readProcessadas();

    return allItems.filter((item) => processadas[item.id] === undefined);
}

/** Devolve `true` se há pelo menos uma linha não processada em `caixa.md`. */
export function temNovidade(): boolean {
    return listarPendentes().length > 0;
}

function formatPendenciaLine(titulo: string, data?: string, hora?: string): string {
    const cleanTitle = titulo.trim().replace(/\s+/g, " ");
    if (data !== undefined) {
        const completa = formatDataCompleta(data);
        const sufixoHora = hora !== undefined ? ` ${hora}` : "";
        return `- [ ] ${cleanTitle} (📅 ${completa}${sufixoHora})`;
    }
    return `- [ ] ${cleanTitle}`;
}

function matchesSectionHeading(line: string, sectionName: string): boolean {
    const match = /^##\s+(.+?)\s*$/.exec(line);
    if (match === null) {
        return false;
    }
    const heading = match[1] ?? "";
    if (sectionName === "Pessoal") {
        return heading.toLowerCase() === "pessoal";
    }
    return heading === sectionName;
}

/**
 * Acrescenta `line` à seção `## <secao>` de `pendencias.md` (criando a seção se não existir).
 * Evita duplicar exatamente a mesma linha dentro da seção.
 */
export function appendPendenciaToMarkdown(
    existing: string,
    secao: string,
    line: string,
): string {
    const base = existing.trim().length === 0 ? "# Pendências\n\n" : existing.replace(/\r\n/g, "\n");
    const lines = base.split("\n");
    const hasTrailingNewline = base.endsWith("\n");
    if (hasTrailingNewline && lines[lines.length - 1] === "") {
        lines.pop();
    }

    const sectionIdx = lines.findIndex((l) => matchesSectionHeading(l, secao));
    if (sectionIdx === -1) {
        const prefix = lines.length > 0 && lines[lines.length - 1] !== "" ? [...lines, ""] : [...lines];
        return `${[...prefix, `## ${secao}`, "", line].join("\n")}\n`;
    }

    let nextHeadingIdx = lines.length;
    for (let i = sectionIdx + 1; i < lines.length; i++) {
        if (/^##\s+/.test(lines[i] ?? "")) {
            nextHeadingIdx = i;
            break;
        }
    }

    // Verifica se a linha exata já existe dentro desta seção
    for (let i = sectionIdx + 1; i < nextHeadingIdx; i++) {
        if ((lines[i] ?? "").trim() === line.trim()) {
            return `${lines.join("\n")}\n`;
        }
    }

    // Insere logo após a última linha não vazia da seção
    let insertIdx = nextHeadingIdx;
    while (insertIdx > sectionIdx + 1 && (lines[insertIdx - 1] ?? "").trim() === "") {
        insertIdx--;
    }

    const updated = [...lines];
    if (insertIdx === sectionIdx + 1) {
        // Seção ainda vazia (só cabeçalho): coloca linha em branco antes do item
        updated.splice(insertIdx, 0, "", line);
        if (nextHeadingIdx < lines.length && (updated[insertIdx + 2] ?? "").trim() !== "") {
            updated.splice(insertIdx + 2, 0, "");
        }
    } else {
        updated.splice(insertIdx, 0, line);
    }

    return `${updated.join("\n")}\n`;
}

function extractEventIdFromOrcaResponse(rawStdout: string): string {
    const trimmed = rawStdout.trim();
    if (trimmed.length === 0) {
        throw new Error("Resposta vazia do `orca calendar create`.");
    }

    let parsed: unknown;
    try {
        parsed = JSON.parse(trimmed) as unknown;
    } catch {
        throw new Error(`Resposta JSON inválida do \`orca calendar create\`: ${trimmed.slice(0, 120)}`);
    }

    if (!isPlainObject(parsed)) {
        throw new Error("Resposta inesperada do `orca calendar create`.");
    }

    if (parsed["ok"] === false) {
        const errField = parsed["error"];
        const errMsg =
            typeof errField === "string"
                ? errField
                : isPlainObject(errField) && typeof errField["message"] === "string"
                    ? errField["message"]
                    : "erro retornado pelo Orca";
        throw new Error(errMsg);
    }

    const result = isPlainObject(parsed["result"]) ? parsed["result"] : undefined;
    const eventObj = result !== undefined && isPlainObject(result["event"])
        ? result["event"]
        : isPlainObject(parsed["event"])
            ? parsed["event"]
            : undefined;

    const candidates: unknown[] = [
        eventObj?.["ref"],
        eventObj?.["id"],
        result?.["ref"],
        result?.["eventId"],
        result?.["id"],
        parsed["ref"],
        parsed["eventId"],
        parsed["id"],
    ];

    for (const candidate of candidates) {
        if (typeof candidate === "string" && candidate.trim().length > 0) {
            return candidate.trim();
        }
    }

    throw new Error("Resposta do `orca calendar create` não contém identificador do evento.");
}

/**
 * Procura no Google Calendar (via `orca calendar list --from <data> --to <data> --json`)
 * um evento cujo campo `body` ou `description` contenha `brain:pendencia:<id>`.
 *
 * Limitação conhecida do Orca atual: `orca calendar list --json` retorna apenas campos de
 * resumo (`ref`, `title`, `start`, `end`, `allDay`, `location`, `attendees`, `recurring`,
 * `status`) e omite `description`/`body` (que hoje só vêm em `orca calendar get`). Ainda assim,
 * esta verificação protege contra duplicação assim que o `list` expuser descrição/corpo ou
 * em ambientes/mocks que já incluam esses campos, enquanto `.brain/eventos.json` atua como
 * proteção local imediata.
 */
function findExistingCalendarEvent(id: string, data: string): string | null {
    const marker = `brain:pendencia:${id}`;
    try {
        const stdout = execFileSync(
            orcaBin(),
            ["calendar", "list", "--from", data, "--to", data, "--json"],
            {
                encoding: "utf-8",
                stdio: ["ignore", "pipe", "pipe"],
                timeout: ORCA_TIMEOUT_MS,
            },
        );
        const trimmed = stdout.trim();
        if (trimmed.length === 0) {
            return null;
        }

        const parsed = JSON.parse(trimmed) as unknown;
        let rawList: unknown;
        if (Array.isArray(parsed)) {
            rawList = parsed;
        } else if (isPlainObject(parsed)) {
            if (parsed["ok"] === false) {
                return null;
            }
            const result = isPlainObject(parsed["result"]) ? parsed["result"] : undefined;
            rawList = result?.["events"] ?? parsed["events"];
        }

        if (!Array.isArray(rawList)) {
            return null;
        }

        for (const item of rawList) {
            if (!isPlainObject(item)) {
                continue;
            }
            if (typeof item["status"] === "string" && item["status"].toLowerCase() === "cancelled") {
                continue;
            }
            const body = typeof item["body"] === "string" ? item["body"] : "";
            const description = typeof item["description"] === "string" ? item["description"] : "";
            if (!body.includes(marker) && !description.includes(marker)) {
                continue;
            }

            const eventId = item["ref"] ?? item["eventId"] ?? item["id"];
            if (typeof eventId === "string" && eventId.trim().length > 0) {
                return eventId.trim();
            }
        }
        return null;
    } catch {
        // Se `list` falhar, deixa o fluxo seguir para `create` (que reportará erro se Orca estiver fora).
        return null;
    }
}

function createCalendarEvent(params: {
    id: string;
    titulo: string;
    data: string;
    hora?: string | undefined;
}): string {
    const args = [
        "calendar",
        "create",
        "--title",
        params.titulo,
        "--start",
        params.hora !== undefined ? `${params.data}T${params.hora}` : params.data,
        ...(params.hora !== undefined ? ["--duration", "30m"] : ["--all-day"]),
        "--body",
        `brain:pendencia:${params.id}`,
        "--json",
    ];

    try {
        const stdout = execFileSync(orcaBin(), args, {
            encoding: "utf-8",
            stdio: ["ignore", "pipe", "pipe"],
            timeout: ORCA_TIMEOUT_MS,
        });
        return extractEventIdFromOrcaResponse(stdout);
    } catch (error) {
        const err = error as NodeJS.ErrnoException & { stderr?: string; stdout?: string };
        if (err.code === "ENOENT") {
            throw new Error(`Binário "${orcaBin()}" não encontrado.`);
        }
        const detail = (err.stderr ?? err.stdout ?? err.message ?? String(error)).trim();
        throw new Error(detail.length > 0 ? detail : "falha ao chamar `orca calendar create`");
    }
}

/**
 * Aplica itens classificados em `pendencias.md`, cria eventos no Google Calendar via Orca
 * (sem duplicar, usando `.brain/eventos.json`), marca processados em `.brain/caixa.json`,
 * faz `commitVault` e registra `recordHealth("caixa", ...)`.
 */
export function aplicarClassificacoes(inputs: AplicarItemInput[]): AplicarResultado {
    return withLockSync("caixa", () => aplicarClassificacoesSemTrava(inputs));
}

function aplicarClassificacoesSemTrava(inputs: AplicarItemInput[]): AplicarResultado {
    const validSlugs = new Set(listProjects().map((p) => p.slug));
    const processadas = readProcessadas();
    const eventos = readEventos();

    // Índice de itens atuais da caixa para preservar texto/quando originais em caixa.json
    const currentById = new Map<string, CaixaItem>();
    if (existsSync(caixaPath())) {
        for (const entry of parseCaixaMarkdown(readFileSync(caixaPath(), "utf-8"))) {
            currentById.set(entry.id, entry);
        }
    }

    const pPath = pendenciasPath();
    const originalPendencias = existsSync(pPath) ? readFileSync(pPath, "utf-8") : "";
    let updatedPendencias = originalPendencias;
    let processadasChanged = false;

    const itensResultado: AplicarResultadoItem[] = [];
    const avisos: string[] = [];
    const erros: string[] = [];

    for (const rawItem of inputs) {
        const id = rawItem.id.trim();
        const titulo = rawItem.titulo.trim().replace(/\s+/g, " ");
        const rawProjeto = rawItem.projeto === null ? null : rawItem.projeto.trim();
        const rawData = rawItem.data?.trim();
        const rawHora = rawItem.hora?.trim();

        const orig = currentById.get(id);
        if (orig === undefined) {
            const aviso = `ID "${id}" não encontrado em caixa.md; item "${titulo}" ignorado.`;
            avisos.push(aviso);
            itensResultado.push({
                id,
                titulo,
                secao: "Pessoal",
                rejeitado: true,
                aviso,
            });
            continue;
        }

        let secao = "Pessoal";
        let aviso: string | undefined;

        if (rawProjeto !== null && rawProjeto.length > 0) {
            if (validSlugs.has(rawProjeto)) {
                secao = rawProjeto;
            } else {
                secao = "Pessoal";
                aviso = `Projeto "${rawProjeto}" não existe; item "${titulo}" movido para Pessoal.`;
                avisos.push(aviso);
            }
        }

        let dataValida: string | undefined;
        if (rawData !== undefined && rawData.length > 0) {
            if (isValidIsoDate(rawData)) {
                dataValida = rawData;
            } else {
                const msg = `Data inválida "${rawData}" no item "${titulo}"; ignorando data.`;
                avisos.push(msg);
                aviso = aviso !== undefined ? `${aviso} ${msg}` : msg;
            }
        }

        let horaValida: string | undefined;
        if (rawHora !== undefined && rawHora.length > 0 && dataValida !== undefined) {
            if (isValidHora(rawHora)) {
                horaValida = rawHora;
            } else {
                const msg = `Hora inválida "${rawHora}" no item "${titulo}"; criando como dia inteiro.`;
                avisos.push(msg);
                aviso = aviso !== undefined ? `${aviso} ${msg}` : msg;
            }
        }

        const jaProcessado = processadas[id] !== undefined;
        if (!jaProcessado) {
            const line = formatPendenciaLine(titulo, dataValida, horaValida);
            updatedPendencias = appendPendenciaToMarkdown(updatedPendencias, secao, line);

            processadas[id] = {
                texto: orig.texto,
                quando: orig.quando,
                processadaEm: new Date().toISOString(),
            };
            processadasChanged = true;
        }

        const itemRes: AplicarResultadoItem = {
            id,
            titulo,
            secao,
            ...(dataValida !== undefined ? { data: dataValida } : {}),
            ...(horaValida !== undefined ? { hora: horaValida } : {}),
            ...(jaProcessado ? { jaProcessado: true } : {}),
            ...(aviso !== undefined ? { aviso } : {}),
        };

        if (dataValida !== undefined) {
            const existingEventId = eventos[id];
            if (existingEventId !== undefined) {
                itemRes.eventId = existingEventId;
                itemRes.eventoJaExistia = true;
            } else {
                const remoteEventId = findExistingCalendarEvent(id, dataValida);
                if (remoteEventId !== null) {
                    eventos[id] = remoteEventId;
                    writeEventos(eventos);
                    itemRes.eventId = remoteEventId;
                    itemRes.eventoJaExistia = true;
                } else {
                    try {
                        const eventId = createCalendarEvent({
                            id,
                            titulo,
                            data: dataValida,
                            hora: horaValida,
                        });
                        eventos[id] = eventId;
                        writeEventos(eventos);
                        itemRes.eventId = eventId;
                    } catch (error) {
                        const msg = error instanceof Error ? error.message : String(error);
                        itemRes.erroCalendario = msg;
                        erros.push(`Falha ao criar evento para "${titulo}": ${msg}`);
                    }
                }
            }
        }

        itensResultado.push(itemRes);
    }

    const pendenciasChanged = updatedPendencias !== originalPendencias;
    if (pendenciasChanged) {
        writeAtomic(pPath, updatedPendencias);
    }
    if (processadasChanged) {
        writeProcessadas(processadas);
    }

    let commitado = false;
    if (pendenciasChanged) {
        const novos = itensResultado.filter(
            (i) => i.jaProcessado !== true && i.rejeitado !== true,
        ).length;
        commitado = commitVault(`caixa: aplica ${novos} ${novos === 1 ? "pendência" : "pendências"}`);
    }

    const ok = erros.length === 0;
    const detail = ok
        ? `${itensResultado.length} ${itensResultado.length === 1 ? "item processado" : "itens processados"}`
        : erros.join("; ");
    recordHealth("caixa", ok, detail);

    return {
        itens: itensResultado,
        avisos,
        erros,
        commitado,
    };
}

function toIsoDateLocal(date: Date): string {
    const y = String(date.getFullYear()).padStart(4, "0");
    const m = String(date.getMonth() + 1).padStart(2, "0");
    const d = String(date.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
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

const PENDENCIA_UNCHECKED_RE = /^\s*-\s+\[\s\]\s+(.+)$/;
const DATE_MARKER_DMY_RE = /\(\s*📅\s*(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{2}:\d{2}))?\s*\)/;
const DATE_MARKER_DM_RE = /\(\s*📅\s*(\d{1,2})\/(\d{1,2})(?:\s+(\d{2}:\d{2}))?\s*\)/;
const DATE_MARKER_ISO_RE = /\(\s*📅\s*(\d{4}-\d{2}-\d{2})(?:\s+(\d{2}:\d{2}))?\s*\)/;

/**
 * Lê `pendencias.md` e devolve pendências em aberto (`- [ ]`) com data `<= dataLimiteIso` (`AAAA-MM-DD`).
 * Aceita `(📅 dd/mm/AAAA)`, `(📅 dd/mm)` (retrocompatível) e `(📅 AAAA-MM-DD)`, com hora opcional.
 */
export function listarPendenciasAte(
    dataLimiteIso: string,
    referencia: Date = new Date(),
): PendenciaComData[] {
    const file = pendenciasPath();
    if (!existsSync(file)) {
        return [];
    }

    const content = readFileSync(file, "utf-8");
    const result: PendenciaComData[] = [];
    let currentSecao = "Pessoal";

    for (const rawLine of content.split(/\r?\n/)) {
        const headingMatch = /^##\s+(.+?)\s*$/.exec(rawLine.trim());
        if (headingMatch !== null) {
            currentSecao = (headingMatch[1] ?? "Pessoal").trim();
            continue;
        }

        const itemMatch = PENDENCIA_UNCHECKED_RE.exec(rawLine);
        if (itemMatch === null) {
            continue;
        }

        const body = (itemMatch[1] ?? "").trim();
        let dataIso: string | null = null;
        let hora: string | undefined;
        let titulo = body;

        const isoMatch = DATE_MARKER_ISO_RE.exec(body);
        const dmyMatch = isoMatch === null ? DATE_MARKER_DMY_RE.exec(body) : null;
        const dmMatch = isoMatch === null && dmyMatch === null ? DATE_MARKER_DM_RE.exec(body) : null;

        if (isoMatch !== null) {
            const candidate = isoMatch[1] ?? "";
            if (isValidIsoDate(candidate)) {
                dataIso = candidate;
                hora = isoMatch[2] !== undefined && isValidHora(isoMatch[2]) ? isoMatch[2] : undefined;
                titulo = body.replace(DATE_MARKER_ISO_RE, "").trim();
            }
        } else if (dmyMatch !== null) {
            const day = String(Number.parseInt(dmyMatch[1] ?? "", 10)).padStart(2, "0");
            const month = String(Number.parseInt(dmyMatch[2] ?? "", 10)).padStart(2, "0");
            const year = dmyMatch[3] ?? "";
            const candidate = `${year}-${month}-${day}`;
            if (isValidIsoDate(candidate)) {
                dataIso = candidate;
                hora = dmyMatch[4] !== undefined && isValidHora(dmyMatch[4]) ? dmyMatch[4] : undefined;
                titulo = body.replace(DATE_MARKER_DMY_RE, "").trim();
            }
        } else if (dmMatch !== null) {
            const day = Number.parseInt(dmMatch[1] ?? "", 10);
            const month = Number.parseInt(dmMatch[2] ?? "", 10);
            dataIso = resolveDayMonthClosest(day, month, referencia);
            hora = dmMatch[3] !== undefined && isValidHora(dmMatch[3]) ? dmMatch[3] : undefined;
            titulo = body.replace(DATE_MARKER_DM_RE, "").trim();
        }

        if (dataIso === null) {
            continue;
        }

        if (dataIso <= dataLimiteIso) {
            result.push({
                secao: currentSecao,
                titulo: titulo.length > 0 ? titulo : body,
                data: dataIso,
                ...(hora !== undefined ? { hora } : {}),
            });
        }
    }

    return result.sort((a, b) => {
        if (a.data !== b.data) {
            return a.data.localeCompare(b.data);
        }
        return (a.hora ?? "99:99").localeCompare(b.hora ?? "99:99");
    });
}

/** Formata um `Date` para `AAAA-MM-DD` no fuso local. */
export function formatLocalIsoDate(date: Date): string {
    return toIsoDateLocal(date);
}
