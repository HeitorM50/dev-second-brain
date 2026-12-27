// Card "Foco": o que o Heitor tem para fazer hoje, na semana e em aberto.
// O motor só LÊ (agenda via Orca, roadmaps, pendências) e monta um JSON; quem
// desenha é o plugin do Obsidian. O plano de estudo é escrito na agenda (pelo
// Claude); aqui nada é planejado, só mostrado.

import { semConcluidas } from "./agenda-concluidas.js";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fetchCalendarEvents, formatLocalIsoTimestamp, toLocalCalendarParts, type CalendarEvent } from "./agenda.js";
import { orcaBin } from "./caixa.js";
import { internalDir, projectDir } from "./paths.js";
import { categoriaCalada, formatLocalIsoDate, listarPendencias } from "./pendencias.js";
import { listProjects } from "./projects.js";
import { calcularCiclo } from "./ritual.js";

export type ItemChecklist = { texto: string; feito: boolean };

export type EventoFoco = {
    data: string;
    inicio: string | null;
    fim: string | null;
    diaInteiro: boolean;
    titulo: string;
    /** Referência do Orca (`calendar:...:event:...`), usada para buscar a descrição. */
    ref: string | null;
    checklist: ItemChecklist[];
    links: string[];
};

export type RoadmapAberto = {
    slug: string;
    nome: string;
    arquivo: string;
    feitas: number;
    total: number;
    faltam: string[];
    proximaReuniao: string | null;
};

export type PendenciaFoco = { texto: string; prazo: string; hora: string | null; categoria: string };

export type Foco = {
    atualizadoEm: string;
    erro: string | null;
    hoje: { data: string; eventos: EventoFoco[] };
    semana: { meta: EventoFoco | null; dias: { data: string; eventos: EventoFoco[] }[] };
    aberto: { roadmaps: RoadmapAberto[]; pendencias: PendenciaFoco[] };
};

/**
 * A descrição do Google Calendar às vezes vem em HTML. Converte para texto: `<br>` e
 * fechamento de bloco viram quebra de linha, `<a href="u">` vira a própria URL e as
 * outras tags somem. Assim o mesmo parser serve para texto e HTML.
 */
function htmlParaTexto(descricao: string): string {
    return descricao
        .replace(/<br\s*\/?>/gi, "\n")
        .replace(/<\/(p|div|li)>/gi, "\n")
        .replace(/<a\s[^>]*href="([^"]+)"[^>]*>.*?<\/a>/gi, " $1 ")
        .replace(/<[^>]+>/g, "")
        .replace(/&amp;/g, "&")
        .replace(/&nbsp;/g, " ");
}

// Marcadores de checklist que o Heitor (e o Claude) usam nas descrições.
const ITEM_RE = /^(?:(☐)|(☑|✅|✔)|-\s*\[( |x|X)\])\s*(.+)$/u;
const URL_RE = /https?:\/\/[^\s<>"]+/g;

/** Tira do evento só o que é acionável: os itens de checklist e os links. */
export function extrairChecklist(descricao: string): { checklist: ItemChecklist[]; links: string[] } {
    const texto = htmlParaTexto(descricao);
    const checklist: ItemChecklist[] = [];
    for (const linha of texto.split(/\r?\n/)) {
        const m = ITEM_RE.exec(linha.trim());
        if (m === null) continue;
        const feito = m[2] !== undefined || (m[3] !== undefined && m[3].toLowerCase() === "x");
        checklist.push({ texto: (m[4] ?? "").trim(), feito });
    }

    const links: string[] = [];
    for (const bruto of texto.match(URL_RE) ?? []) {
        // Pontuação colada no fim ("...a." ou "(...b)") não faz parte do link.
        const url = bruto.replace(/[.,;:!?)\]]+$/, "");
        if (!links.includes(url)) links.push(url);
    }
    return { checklist, links };
}

export function ehMeta(titulo: string): boolean {
    return titulo.trim().startsWith("📌 Meta");
}

/**
 * A Meta é um evento de dia inteiro só no primeiro dia da semana. Por isso a "Meta da
 * semana" é a mais recente até hoje; se ainda não houver, a próxima.
 */
export function escolherMeta(eventos: EventoFoco[], hoje: string): EventoFoco | null {
    const metas = eventos.filter((e) => ehMeta(e.titulo)).sort((a, b) => a.data.localeCompare(b.data));
    const passadas = metas.filter((e) => e.data <= hoje);
    return passadas.at(-1) ?? metas.find((e) => e.data > hoje) ?? null;
}

/** Conta as tarefas `- [x]` / `- [ ]` de um roadmap e lista as que faltam. */
export function lerRoadmapAberto(markdown: string): { feitas: number; total: number; faltam: string[] } {
    let feitas = 0;
    let total = 0;
    const faltam: string[] = [];
    for (const linha of markdown.split(/\r?\n/)) {
        const m = /^\s*-\s*\[( |x|X)\]\s*(.+)$/.exec(linha);
        if (m === null) continue;
        total++;
        if (m[1] === " ") faltam.push((m[2] ?? "").trim());
        else feitas++;
    }
    return { feitas, total, faltam };
}

// ---------------------------------------------------------------------------
// Montagem com I/O: agenda (Orca), roadmaps e pendências, com cache em .brain/.
// ---------------------------------------------------------------------------

const CACHE_VALIDADE_MS = 15 * 60 * 1000;
const GET_TIMEOUT_MS = 20_000;

type FocoCache = { geradoEm: number; foco: Foco };

function focoCachePath(): string {
    return join(internalDir(), "foco.json");
}

function lerCache(): FocoCache | null {
    try {
        const parsed = JSON.parse(readFileSync(focoCachePath(), "utf-8")) as FocoCache;
        return typeof parsed.geradoEm === "number" && parsed.foco !== undefined ? parsed : null;
    } catch {
        return null;
    }
}

function gravarCache(cache: FocoCache): void {
    const destino = focoCachePath();
    mkdirSync(dirname(destino), { recursive: true });
    const tmp = `${destino}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(cache, null, 2)}\n`, "utf-8");
    renameSync(tmp, destino);
}

/** Soma dias a uma data `AAAA-MM-DD` (meio-dia local, para não tropeçar em fuso). */
function somarDias(data: string, dias: number): string {
    const d = new Date(`${data}T12:00:00`);
    d.setDate(d.getDate() + dias);
    return formatLocalIsoDate(d);
}

function focoVazio(hoje: string, agora: Date, erro: string | null): Foco {
    return {
        atualizadoEm: formatLocalIsoTimestamp(agora),
        erro,
        hoje: { data: hoje, eventos: [] },
        semana: { meta: null, dias: [] },
        aberto: { roadmaps: [], pendencias: [] },
    };
}

/**
 * Agenda vinda do cache quando o Orca falha. Se o cache é de outro dia, o "hoje" dele
 * não serve: os eventos de hoje saem da lista de dias que o cache já tinha (sem
 * checklist, porque a descrição só é buscada para o dia de hoje) e a semana perde os
 * dias que já passaram.
 */
function agendaDoCache(cache: Foco | null, hoje: string, agora: Date): Foco {
    if (cache === null) return focoVazio(hoje, agora, null);
    if (cache.hoje.data === hoje) return cache;
    const doDia = cache.semana.dias.find((d) => d.data === hoje)?.eventos ?? [];
    return {
        ...cache,
        hoje: { data: hoje, eventos: doDia },
        semana: { meta: cache.semana.meta, dias: cache.semana.dias.filter((d) => d.data > hoje) },
    };
}

/** Descrição de um evento via `orca calendar get`. Falha vira descrição vazia. */
function buscarDescricao(ref: string): string {
    try {
        const stdout = execFileSync(orcaBin(), ["calendar", "get", "--ref", ref, "--json"], {
            encoding: "utf-8",
            stdio: ["ignore", "pipe", "pipe"],
            timeout: GET_TIMEOUT_MS,
        });
        const parsed = JSON.parse(stdout) as { result?: { event?: { description?: unknown } } };
        const desc = parsed.result?.event?.description;
        return typeof desc === "string" ? desc : "";
    } catch {
        return "";
    }
}

function comDescricao(ev: EventoFoco): EventoFoco {
    return ev.ref === null ? ev : { ...ev, ...extrairChecklist(buscarDescricao(ev.ref)) };
}

function paraEventoFoco(ev: CalendarEvent): EventoFoco | null {
    const ini = toLocalCalendarParts(ev.start, ev.allDay);
    if (ini.date === null) return null;
    const fim = !ev.allDay && ev.end !== undefined ? toLocalCalendarParts(ev.end, false) : null;
    return {
        data: ini.date,
        inicio: ev.allDay ? null : ini.time,
        fim: ev.allDay ? null : (fim?.time ?? null),
        diaInteiro: ev.allDay,
        titulo: ev.title,
        ref: ev.ref ?? null,
        checklist: [],
        links: [],
    };
}

const porHorario = (a: EventoFoco, b: EventoFoco) => (a.inicio ?? "").localeCompare(b.inicio ?? "");

function roadmapsAbertos(agora: Date): RoadmapAberto[] {
    const out: RoadmapAberto[] = [];
    for (const p of listProjects()) {
        if (p.status !== "ativo") continue;
        const dir = join(projectDir(p.slug), "roadmaps");
        if (!existsSync(dir)) continue;
        const ultimo = readdirSync(dir).filter((n) => /^semana-.*\.md$/.test(n)).sort().at(-1);
        if (ultimo === undefined) continue;
        const { feitas, total, faltam } = lerRoadmapAberto(readFileSync(join(dir, ultimo), "utf-8"));
        let proximaReuniao: string | null = null;
        if (p.reuniao !== undefined) {
            try {
                // No dia da reunião o ciclo já virou (próxima = +7 dias), mas para o
                // Heitor a reunião que importa é a de hoje.
                const ciclo = calcularCiclo(p.reuniao, agora);
                proximaReuniao = ciclo.diasDesdeReuniao === 0 ? ciclo.ultimaReuniaoYmd : ciclo.proximaReuniaoYmd;
            } catch {
                proximaReuniao = null;
            }
        }
        out.push({ slug: p.slug, nome: p.nome, arquivo: `projetos/${p.slug}/roadmaps/${ultimo}`, feitas, total, faltam, proximaReuniao });
    }
    return out;
}

function pendenciasProximas(hoje: string, agora: Date): PendenciaFoco[] {
    const limite = somarDias(hoje, 7);
    const out: PendenciaFoco[] = [];
    const calada = categoriaCalada();
    for (const cat of listarPendencias({ referencia: agora }).filter(({ nome }) => !calada(nome))) {
        for (const item of cat.itens) {
            if (item.feito || item.prazo === null || item.prazo > limite) continue;
            out.push({ texto: item.texto, prazo: item.prazo, hora: item.hora, categoria: cat.nome });
        }
    }
    return out.sort((a, b) => a.prazo.localeCompare(b.prazo) || (a.hora ?? "").localeCompare(b.hora ?? ""));
}

/**
 * Monta o foco. Usa o cache de `.brain/foco.json` se tiver menos de 15 min e for do
 * mesmo dia, a não ser que `forcar`. Sem Orca, devolve o último cache (ou seções
 * vazias) com `erro` preenchido; nunca lança.
 */
export function montarFoco(opts: { agora?: Date; forcar?: boolean } = {}): Foco {
    const agora = opts.agora ?? new Date();
    const hoje = formatLocalIsoDate(agora);
    const cache = lerCache();

    if (opts.forcar !== true && cache !== null && cache.foco.hoje.data === hoje
        && agora.getTime() - cache.geradoEm < CACHE_VALIDADE_MS) {
        return cache.foco;
    }

    // Janela para trás de 7 dias: a Meta da semana fica só no primeiro dia.
    const resultado = fetchCalendarEvents({ de: somarDias(hoje, -7), ate: somarDias(hoje, 8) });
    // Roadmaps e pendências são arquivos locais: sempre lidos na hora, com ou sem Orca.
    const aberto = { roadmaps: roadmapsAbertos(agora), pendencias: pendenciasProximas(hoje, agora) };

    if (!resultado.ok) {
        return { ...agendaDoCache(cache?.foco ?? null, hoje, agora), aberto, erro: resultado.reason };
    }

    const eventos = semConcluidas(
        resultado.events.map(paraEventoFoco).filter((e): e is EventoFoco => e !== null),
        (e) => e,
    );
    const meta = escolherMeta(eventos, hoje);
    const dias = Array.from({ length: 7 }, (_, i) => somarDias(hoje, i + 1));

    const foco: Foco = {
        atualizadoEm: formatLocalIsoTimestamp(agora),
        erro: null,
        hoje: {
            data: hoje,
            eventos: eventos.filter((e) => e.data === hoje && !ehMeta(e.titulo)).sort(porHorario).map(comDescricao),
        },
        semana: {
            meta: meta === null ? null : comDescricao(meta),
            dias: dias.map((data) => ({
                data,
                eventos: eventos.filter((e) => e.data === data && !ehMeta(e.titulo)).sort(porHorario),
            })),
        },
        aberto,
    };
    gravarCache({ geradoEm: agora.getTime(), foco });
    return foco;
}
