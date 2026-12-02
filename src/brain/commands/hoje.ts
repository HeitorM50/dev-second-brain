import { execFileSync } from "node:child_process";
import { recordHealth } from "../../health.js";
import {
    formatDataCurta,
    formatLocalIsoDate,
    listarPendenciasAte,
    orcaBin,
    type PendenciaComData,
} from "../../vault/caixa.js";
import { commitVault } from "../../vault/git.js";
import { painelPath, renderSection } from "../../vault/painel.js";

export const description = "Atualiza a seção 'hoje' do painel Início.md com agenda e pendências até amanhã.";

export type CalendarEvent = {
    title: string;
    start: string;
    end?: string;
    allDay: boolean;
    location?: string;
};

export type CalendarFetchResult =
    | { ok: true; events: CalendarEvent[] }
    | { ok: false; reason: string };

const ORCA_TIMEOUT_MS = 30_000;

function printUsage(stream: NodeJS.WriteStream): void {
    stream.write(
        [
            "Uso:",
            "  brain hoje",
            "",
        ].join("\n"),
    );
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function pad2(n: number): string {
    return String(n).padStart(2, "0");
}

/**
 * Escapa metacaracteres Markdown e remove quebras de linha de textos externos
 * (como título e local de convites do Google Calendar) para evitar injeção de links/imagens/HTML.
 */
export function escapeMarkdownInline(text: string): string {
    return text
        .replace(/[\r\n]+/g, " ")
        .trim()
        .replace(/([\\!\[\]()<>`*_#|])/g, "\\$1");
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

function parseCalendarEvents(rawStdout: string): CalendarFetchResult {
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
        });
    }

    events.sort((a, b) => eventSortKey(a) - eventSortKey(b));
    return { ok: true, events };
}

/** Busca eventos de hoje e amanhã via `orca calendar list --json` sem lançar erro. */
export function fetchCalendarEvents(): CalendarFetchResult {
    try {
        const stdout = execFileSync(orcaBin(), ["calendar", "list", "--json"], {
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

function formatCalendarEventLine(event: CalendarEvent): string {
    const safeTitle = escapeMarkdownInline(event.title);
    const safeLoc = event.location !== undefined
        ? escapeMarkdownInline(event.location)
        : undefined;
    const loc = safeLoc !== undefined && safeLoc.length > 0 ? ` (${safeLoc})` : "";

    if (event.allDay) {
        return `- dia inteiro · ${safeTitle}${loc}`;
    }

    const startLocal = toLocalCalendarParts(event.start, false);
    const endLocal = event.end !== undefined ? toLocalCalendarParts(event.end, false) : null;

    if (
        startLocal.time !== null
        && endLocal?.time !== null
        && endLocal?.time !== undefined
        && startLocal.date === endLocal.date
    ) {
        return `- ${startLocal.time}–${endLocal.time} · ${safeTitle}${loc}`;
    }
    if (startLocal.time !== null) {
        return `- ${startLocal.time} · ${safeTitle}${loc}`;
    }
    return `- ${safeTitle}${loc}`;
}

function formatPendenciaHojeLine(
    p: PendenciaComData,
    hojeIso: string,
    amanhaIso: string,
): string {
    const curta = formatDataCurta(p.data);
    const horaPart = p.hora !== undefined ? ` ${p.hora}` : "";
    let quandoLabel: string;
    if (p.data < hojeIso) {
        quandoLabel = `atrasada, ${curta}${horaPart}`;
    } else if (p.data === hojeIso) {
        quandoLabel = `hoje, ${curta}${horaPart}`;
    } else if (p.data === amanhaIso) {
        quandoLabel = `amanhã, ${curta}${horaPart}`;
    } else {
        quandoLabel = `${curta}${horaPart}`;
    }

    return `- [ ] ${p.titulo} — ${p.secao} (${quandoLabel})`;
}

/** Monta o markdown da seção `hoje` do painel `Início.md`. */
export function buildHojeSection(
    agora: Date,
    calendar: CalendarFetchResult,
    pendencias: PendenciaComData[],
): string {
    const hojeIso = formatLocalIsoDate(agora);
    const amanhaDate = new Date(agora.getFullYear(), agora.getMonth(), agora.getDate() + 1);
    const amanhaIso = formatLocalIsoDate(amanhaDate);

    const lines: string[] = ["## Hoje", ""];

    if (!calendar.ok) {
        lines.push(`Agenda indisponível (Orca ou Google Calendar não conectado: ${calendar.reason}).`);
    } else {
        const eventosHoje = calendar.events.filter(
            (e) => toLocalCalendarParts(e.start, e.allDay).date === hojeIso,
        );
        const eventosAmanha = calendar.events.filter(
            (e) => toLocalCalendarParts(e.start, e.allDay).date === amanhaIso,
        );
        const outros = calendar.events.filter((e) => {
            const d = toLocalCalendarParts(e.start, e.allDay).date;
            return d !== hojeIso && d !== amanhaIso;
        });

        if (eventosHoje.length === 0 && eventosAmanha.length === 0 && outros.length === 0) {
            lines.push("### Agenda", "Nenhum evento hoje ou amanhã.");
        } else {
            if (eventosHoje.length > 0) {
                lines.push(`### Agenda — hoje (${formatDataCurta(hojeIso)})`);
                for (const ev of eventosHoje) {
                    lines.push(formatCalendarEventLine(ev));
                }
            }
            if (eventosAmanha.length > 0) {
                if (eventosHoje.length > 0) {
                    lines.push("");
                }
                lines.push(`### Agenda — amanhã (${formatDataCurta(amanhaIso)})`);
                for (const ev of eventosAmanha) {
                    lines.push(formatCalendarEventLine(ev));
                }
            }
            if (outros.length > 0) {
                if (eventosHoje.length > 0 || eventosAmanha.length > 0) {
                    lines.push("");
                }
                lines.push("### Agenda — próximos");
                for (const ev of outros) {
                    const d = toLocalCalendarParts(ev.start, ev.allDay).date;
                    const prefix = d !== null ? `[${formatDataCurta(d)}] ` : "";
                    lines.push(`- ${prefix}${formatCalendarEventLine(ev).slice(2)}`);
                }
            }
        }
    }

    lines.push("", "### Pendências até amanhã");
    if (pendencias.length === 0) {
        lines.push("Nenhuma pendência com prazo até amanhã.");
    } else {
        for (const p of pendencias) {
            lines.push(formatPendenciaHojeLine(p, hojeIso, amanhaIso));
        }
    }

    return lines.join("\n");
}

export async function run(args: string[]): Promise<number> {
    if (args.includes("--help") || args.includes("-h")) {
        printUsage(process.stdout);
        return 0;
    }

    if (args.length > 0) {
        process.stderr.write(`Argumento inesperado: "${args[0]}".\n`);
        printUsage(process.stderr);
        return 2;
    }

    const agora = new Date();
    const amanhaDate = new Date(agora.getFullYear(), agora.getMonth(), agora.getDate() + 1);
    const amanhaIso = formatLocalIsoDate(amanhaDate);

    const calendar = fetchCalendarEvents();
    const pendencias = listarPendenciasAte(amanhaIso, agora);
    const markdown = buildHojeSection(agora, calendar, pendencias);

    renderSection("hoje", markdown);
    commitVault("hoje: atualiza");

    if (calendar.ok) {
        recordHealth(
            "hoje",
            true,
            `${calendar.events.length} eventos, ${pendencias.length} pendências`,
        );
    } else {
        recordHealth("hoje", false, `agenda indisponível: ${calendar.reason}`);
    }

    process.stdout.write(`Seção "hoje" atualizada em ${painelPath()}.\n`);
    return 0;
}
