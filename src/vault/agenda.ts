import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { orcaBin } from "./caixa.js";
import { withLockSync } from "./lock.js";
import { internalDir } from "./paths.js";
import { formatLocalIsoDate, isValidIsoDate } from "./pendencias.js";

export type CalendarEvent = {
    title: string;
    start: string;
    end?: string;
    allDay: boolean;
    location?: string;
    /** Referência do Orca (`calendar:...:event:...`); usada por `orca calendar get`. */
    ref?: string;
    /** Quantas pessoas foram convidadas. */
    convidados?: number;
};

export type CalendarFetchResult =
    | { ok: true; events: CalendarEvent[]; nextPageToken?: string; truncated?: boolean }
    | { ok: false; reason: string };

export type AgendaEvento = {
    data: string;
    inicio: string | null;
    fim: string | null;
    diaInteiro: boolean;
    titulo: string;
    local: string | null;
};

export type AgendaOrigem = "orca" | "cache" | "indisponivel";

export type AgendaResposta = {
    origem: AgendaOrigem;
    atualizadoEm: string | null;
    erro: string | null;
    eventos: AgendaEvento[];
};

type AgendaCacheEntry = {
    de: string;
    ate: string;
    atualizadoEm: string;
    eventos: AgendaEvento[];
};

type AgendaCacheFile = {
    intervalos: Record<string, AgendaCacheEntry>;
};

const ORCA_TIMEOUT_MS = 30_000;
const MAX_CACHE_ENTRIES = 24;
/** Teto de páginas seguidas via `nextPageToken` no `orca calendar list` (~300 eventos). */
export const MAX_AGENDA_PAGES = 15;

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function pad2(n: number): string {
    return String(n).padStart(2, "0");
}

/** Formata um `Date` como ISO 8601 com deslocamento do fuso local (`AAAA-MM-DDTHH:MM:SS±HH:MM`). */
export function formatLocalIsoTimestamp(date: Date): string {
    const offsetMin = -date.getTimezoneOffset();
    const sign = offsetMin >= 0 ? "+" : "-";
    const absMin = Math.abs(offsetMin);
    const offH = pad2(Math.floor(absMin / 60));
    const offM = pad2(absMin % 60);
    return (
        `${formatLocalIsoDate(date)}T`
        + `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`
        + `${sign}${offH}:${offM}`
    );
}

/** Caminho do cache local da agenda em `<BRAIN_HOME>/.brain/agenda-cache.json`. */
export function agendaCachePath(): string {
    return join(internalDir(), "agenda-cache.json");
}

/** Intervalo padrão da agenda: do dia 1 ao último dia do mês atual (no fuso local). */
export function defaultAgendaRange(agora: Date = new Date()): { de: string; ate: string } {
    const primeiroDia = new Date(agora.getFullYear(), agora.getMonth(), 1);
    const ultimoDia = new Date(agora.getFullYear(), agora.getMonth() + 1, 0);
    return {
        de: formatLocalIsoDate(primeiroDia),
        ate: formatLocalIsoDate(ultimoDia),
    };
}

/**
 * Converte um instante ISO do Calendar para data (`AAAA-MM-DD`) e hora (`HH:MM`) no fuso local.
 * Eventos de dia inteiro (`allDay` ou sem parte de hora) mantêm a data civil sem deslocamento de fuso.
 */
export function toLocalCalendarParts(
    raw: string,
    allDay: boolean,
): { date: string | null; time: string | null } {
    const trimmed = raw.trim();
    if (allDay || !trimmed.includes("T")) {
        const match = /^(\d{4}-\d{2}-\d{2})/.exec(trimmed);
        return { date: match !== null ? (match[1] ?? null) : null, time: null };
    }

    const parsed = new Date(trimmed);
    if (!Number.isNaN(parsed.getTime())) {
        return {
            date: formatLocalIsoDate(parsed),
            time: `${pad2(parsed.getHours())}:${pad2(parsed.getMinutes())}`,
        };
    }

    const dateMatch = /^(\d{4}-\d{2}-\d{2})/.exec(trimmed);
    const timeMatch = /T(\d{2}:\d{2})/.exec(trimmed);
    return {
        date: dateMatch !== null ? (dateMatch[1] ?? null) : null,
        time: timeMatch !== null ? (timeMatch[1] ?? null) : null,
    };
}

function eventSortKey(event: CalendarEvent): number {
    if (event.allDay || !event.start.includes("T")) {
        const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(event.start.trim());
        if (match !== null) {
            return new Date(
                Number.parseInt(match[1] ?? "0", 10),
                Number.parseInt(match[2] ?? "1", 10) - 1,
                Number.parseInt(match[3] ?? "1", 10),
                0,
                0,
                0,
            ).getTime();
        }
    }
    const ms = new Date(event.start).getTime();
    return Number.isNaN(ms) ? Number.POSITIVE_INFINITY : ms;
}

/** Analisa a saída JSON do `orca calendar list --json`, descartando eventos cancelados. */
export function parseCalendarEvents(rawStdout: string): CalendarFetchResult {
    const trimmed = rawStdout.trim();
    if (trimmed.length === 0) {
        return { ok: false, reason: "resposta vazia do Orca" };
    }

    let parsed: unknown;
    try {
        parsed = JSON.parse(trimmed) as unknown;
    } catch {
        return { ok: false, reason: "resposta inválida do Orca" };
    }

    let rawList: unknown;
    let nextPageToken: string | undefined;
    if (Array.isArray(parsed)) {
        rawList = parsed;
    } else if (isPlainObject(parsed)) {
        if (parsed["ok"] === false) {
            const errField = parsed["error"];
            const reason =
                typeof errField === "string"
                    ? errField
                    : isPlainObject(errField) && typeof errField["message"] === "string"
                        ? errField["message"]
                        : "Google Calendar indisponível no Orca";
            return { ok: false, reason };
        }

        const result = isPlainObject(parsed["result"]) ? parsed["result"] : undefined;
        rawList = result?.["events"] ?? parsed["events"];
        const rawToken = result?.["nextPageToken"] ?? parsed["nextPageToken"];
        if (typeof rawToken === "string" && rawToken.trim().length > 0) {
            nextPageToken = rawToken.trim();
        }
    }

    if (!Array.isArray(rawList)) {
        return { ok: false, reason: "lista de eventos ausente na resposta do Orca" };
    }

    const events: CalendarEvent[] = [];
    for (const item of rawList) {
        if (!isPlainObject(item)) {
            continue;
        }
        if (typeof item["status"] === "string" && item["status"].toLowerCase() === "cancelled") {
            continue;
        }

        const rawTitle = item["title"] ?? item["summary"];
        const title = typeof rawTitle === "string" && rawTitle.trim().length > 0
            ? rawTitle.trim()
            : "(sem título)";

        const rawStart = item["start"];
        const start = typeof rawStart === "string"
            ? rawStart.trim()
            : isPlainObject(rawStart)
                ? String(rawStart["dateTime"] ?? rawStart["date"] ?? "").trim()
                : "";
        if (start.length === 0) {
            continue;
        }

        const rawEnd = item["end"];
        const end = typeof rawEnd === "string"
            ? rawEnd.trim()
            : isPlainObject(rawEnd)
                ? String(rawEnd["dateTime"] ?? rawEnd["date"] ?? "").trim()
                : undefined;

        const allDay = typeof item["allDay"] === "boolean"
            ? item["allDay"]
            : !start.includes("T");

        const rawLocation = item["location"];
        const location = typeof rawLocation === "string" && rawLocation.trim().length > 0
            ? rawLocation.trim()
            : undefined;

        events.push({
            title,
            start,
            allDay,
            ...(end !== undefined && end.length > 0 ? { end } : {}),
            ...(location !== undefined ? { location } : {}),
            ...(typeof item["ref"] === "string" && item["ref"].length > 0 ? { ref: item["ref"] } : {}),
            ...(Array.isArray(item["attendees"]) ? { convidados: item["attendees"].length } : {}),
        });
    }

    events.sort((a, b) => eventSortKey(a) - eventSortKey(b));
    return {
        ok: true,
        events,
        ...(nextPageToken !== undefined ? { nextPageToken } : {}),
    };
}

function fetchCalendarPage(
    baseArgs: readonly string[],
    pageToken?: string,
): CalendarFetchResult {
    const args = pageToken !== undefined ? [...baseArgs, "--page", pageToken] : [...baseArgs];
    try {
        const stdout = execFileSync(orcaBin(), args, {
            encoding: "utf-8",
            stdio: ["ignore", "pipe", "pipe"],
            timeout: ORCA_TIMEOUT_MS,
        });
        return parseCalendarEvents(stdout);
    } catch (error) {
        const err = error as NodeJS.ErrnoException & { stderr?: string; stdout?: string };
        if (err.code === "ENOENT") {
            return { ok: false, reason: "Orca não encontrado" };
        }
        const rawOut = (err.stdout ?? "").trim();
        if (rawOut.startsWith("{")) {
            const parsed = parseCalendarEvents(rawOut);
            if (!parsed.ok) {
                return parsed;
            }
        }
        const detail = (err.stderr ?? err.message ?? String(error)).trim().split(/\r?\n/)[0] ?? "";
        return {
            ok: false,
            reason: detail.length > 0 ? detail : "Orca ou Google Calendar indisponível",
        };
    }
}

/**
 * Busca eventos via `orca calendar list --json` (com `--from`/`--to` opcionais) sem lançar erro.
 * Segue `nextPageToken` com `--page <token>` até acabar ou bater `maxPages` (padrão: 15).
 * Reaproveitada tanto por `brain hoje` quanto por `brain agenda`.
 */
export function fetchCalendarEvents(
    range?: { de: string; ate: string },
    opts: { maxPages?: number } = {},
): CalendarFetchResult {
    const maxPages = Math.max(1, opts.maxPages ?? MAX_AGENDA_PAGES);
    const baseArgs = ["calendar", "list", "--json"];
    if (range !== undefined) {
        baseArgs.push("--from", range.de, "--to", range.ate);
    }

    const allEvents: CalendarEvent[] = [];
    const seenTokens = new Set<string>();
    let pageToken: string | undefined;
    let truncated = false;

    for (let page = 1; page <= maxPages; page++) {
        const res = fetchCalendarPage(baseArgs, pageToken);
        if (!res.ok) {
            return res;
        }
        allEvents.push(...res.events);

        const nextToken = res.nextPageToken;
        if (nextToken === undefined) {
            break;
        }
        // Teto de páginas atingido (ou token repetido): devolve o que já veio e sinaliza truncamento.
        if (page === maxPages || seenTokens.has(nextToken)) {
            truncated = true;
            break;
        }
        seenTokens.add(nextToken);
        pageToken = nextToken;
    }

    allEvents.sort((a, b) => eventSortKey(a) - eventSortKey(b));
    return {
        ok: true,
        events: allEvents,
        ...(truncated ? { truncated: true } : {}),
    };
}

function toAgendaEventos(events: CalendarEvent[]): AgendaEvento[] {
    const out: AgendaEvento[] = [];
    for (const ev of events) {
        const startLocal = toLocalCalendarParts(ev.start, ev.allDay);
        if (startLocal.date === null) {
            continue;
        }
        const endLocal = !ev.allDay && ev.end !== undefined
            ? toLocalCalendarParts(ev.end, false)
            : null;
        out.push({
            data: startLocal.date,
            inicio: ev.allDay ? null : startLocal.time,
            fim: ev.allDay ? null : (endLocal?.time ?? null),
            diaInteiro: ev.allDay,
            titulo: ev.title,
            local: ev.location ?? null,
        });
    }
    return out;
}

function writeAtomic(targetPath: string, content: string): void {
    const dir = dirname(targetPath);
    mkdirSync(dir, { recursive: true });

    const tmpPath = join(
        dir,
        `.agenda-cache.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`,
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

function isValidAgendaEvento(value: unknown): value is AgendaEvento {
    if (!isPlainObject(value)) {
        return false;
    }
    return (
        typeof value["data"] === "string"
        && (typeof value["inicio"] === "string" || value["inicio"] === null)
        && (typeof value["fim"] === "string" || value["fim"] === null)
        && typeof value["diaInteiro"] === "boolean"
        && typeof value["titulo"] === "string"
        && (typeof value["local"] === "string" || value["local"] === null)
    );
}

function readCacheMap(): Record<string, AgendaCacheEntry> {
    const file = agendaCachePath();
    if (!existsSync(file)) {
        return {};
    }

    try {
        const parsed = JSON.parse(readFileSync(file, "utf-8")) as unknown;
        if (!isPlainObject(parsed) || !isPlainObject(parsed["intervalos"])) {
            return {};
        }

        const out: Record<string, AgendaCacheEntry> = {};
        for (const [key, rawEntry] of Object.entries(parsed["intervalos"])) {
            if (!isPlainObject(rawEntry)) {
                continue;
            }
            const de = rawEntry["de"];
            const ate = rawEntry["ate"];
            const atualizadoEm = rawEntry["atualizadoEm"];
            const eventos = rawEntry["eventos"];
            if (
                typeof de !== "string"
                || typeof ate !== "string"
                || typeof atualizadoEm !== "string"
                || !Array.isArray(eventos)
                || !isValidIsoDate(de)
                || !isValidIsoDate(ate)
            ) {
                continue;
            }
            out[key] = {
                de,
                ate,
                atualizadoEm,
                eventos: eventos.filter(isValidAgendaEvento),
            };
        }
        return out;
    } catch {
        return {};
    }
}

function saveCacheEntry(entry: AgendaCacheEntry): void {
    // Trava separada da caixa para não bloquear escrita de pendências durante atualização do cache.
    withLockSync("agenda-cache", () => {
        const intervalos = readCacheMap();
        const key = `${entry.de}..${entry.ate}`;
        intervalos[key] = entry;

        const keys = Object.keys(intervalos);
        if (keys.length > MAX_CACHE_ENTRIES) {
            const sorted = keys.sort((a, b) =>
                (intervalos[b]?.atualizadoEm ?? "").localeCompare(intervalos[a]?.atualizadoEm ?? ""),
            );
            for (const oldKey of sorted.slice(MAX_CACHE_ENTRIES)) {
                delete intervalos[oldKey];
            }
        }

        const payload: AgendaCacheFile = { intervalos };
        writeAtomic(agendaCachePath(), `${JSON.stringify(payload, null, 2)}\n`);
    });
}

function findCachedEntry(
    de: string,
    ate: string,
): { atualizadoEm: string; eventos: AgendaEvento[] } | null {
    const intervalos = readCacheMap();
    const exact = intervalos[`${de}..${ate}`];
    if (exact !== undefined) {
        return {
            atualizadoEm: exact.atualizadoEm,
            eventos: exact.eventos,
        };
    }

    // Se existe um intervalo em cache que cobre [de, ate] (ex.: mês inteiro já em cache),
    // reaproveita os eventos da janela pedida em vez de devolver "indisponivel".
    let best: AgendaCacheEntry | null = null;
    for (const entry of Object.values(intervalos)) {
        if (entry.de <= de && entry.ate >= ate) {
            if (best === null || entry.atualizadoEm > best.atualizadoEm) {
                best = entry;
            }
        }
    }

    if (best === null) {
        return null;
    }

    return {
        atualizadoEm: best.atualizadoEm,
        eventos: best.eventos.filter((ev) => ev.data >= de && ev.data <= ate),
    };
}

/**
 * Consulta a agenda do intervalo `[de, ate]` (padrão: mês atual).
 * 1. Tenta buscar ao vivo via Orca (`origem: "orca"`) e grava no cache em `.brain/`.
 * 2. Se o Orca falhar e houver cache compatível, devolve do cache (`origem: "cache"`).
 * 3. Sem Orca e sem cache, devolve `origem: "indisponivel"`, `eventos: []` e o motivo em `erro`.
 */
export function consultarAgenda(opts: {
    de?: string | undefined;
    ate?: string | undefined;
    agora?: Date | undefined;
} = {}): AgendaResposta {
    const agora = opts.agora ?? new Date();
    const padrao = defaultAgendaRange(agora);
    const de = opts.de ?? padrao.de;
    const ate = opts.ate ?? padrao.ate;

    const result = fetchCalendarEvents({ de, ate }, { maxPages: MAX_AGENDA_PAGES });
    if (result.ok) {
        const eventos = toAgendaEventos(result.events);
        const atualizadoEm = formatLocalIsoTimestamp(agora);
        saveCacheEntry({ de, ate, atualizadoEm, eventos });
        return {
            origem: "orca",
            atualizadoEm,
            erro: result.truncated === true ? "agenda truncada" : null,
            eventos,
        };
    }

    const cached = findCachedEntry(de, ate);
    if (cached !== null) {
        return {
            origem: "cache",
            atualizadoEm: cached.atualizadoEm,
            erro: result.reason,
            eventos: cached.eventos,
        };
    }

    return {
        origem: "indisponivel",
        atualizadoEm: null,
        erro: result.reason,
        eventos: [],
    };
}
