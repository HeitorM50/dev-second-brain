import { recordHealth } from "../../health.js";
import {
    fetchCalendarEvents,
    toLocalCalendarParts,
    type CalendarEvent,
    type CalendarFetchResult,
} from "../../vault/agenda.js";
import {
    formatDataCurta,
    formatLocalIsoDate,
    listarPendenciasAte,
    type PendenciaComData,
} from "../../vault/caixa.js";
import { limparEventosConcluidos, semConcluidas } from "../../vault/agenda-concluidas.js";
import { atualizarPainelSugestoes } from "../../vault/sugestoes.js";
import { commitVault } from "../../vault/git.js";
import { painelPath, renderSection } from "../../vault/painel.js";

export {
    fetchCalendarEvents,
    toLocalCalendarParts,
    type CalendarEvent,
    type CalendarFetchResult,
};

export const description = "Atualiza a seção 'hoje' do painel Início.md com agenda e pendências até amanhã.";

function printUsage(stream: NodeJS.WriteStream): void {
    stream.write(
        [
            "Uso:",
            "  brain hoje",
            "",
        ].join("\n"),
    );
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

    // Antes de ler a agenda: o que já foi concluído sai do Google e da lista.
    limparEventosConcluidos(agora);
    const bruto = fetchCalendarEvents();
    const calendar = bruto.ok
        ? {
            ...bruto,
            events: semConcluidas(bruto.events, (e) => ({
                titulo: e.title,
                data: toLocalCalendarParts(e.start, e.allDay).date,
            })),
        }
        : bruto;
    const pendencias = listarPendenciasAte(amanhaIso, agora);
    const markdown = buildHojeSection(agora, calendar, pendencias);

    renderSection("hoje", markdown);
    atualizarPainelSugestoes(agora);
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
