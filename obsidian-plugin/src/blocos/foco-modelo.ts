// Tipos e formatação do card Foco. O JSON vem de `brain foco --json` (src/vault/foco.ts
// no motor); os tipos são copiados aqui porque o plugin não importa o motor.

export type ItemChecklist = { texto: string; feito: boolean };

export type EventoFoco = {
    data: string;
    inicio: string | null;
    fim: string | null;
    diaInteiro: boolean;
    titulo: string;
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

const DIAS = ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"];

/** Meio-dia local: evita que o fuso empurre a data para o dia anterior. */
function paraData(iso: string): Date {
    return new Date(`${iso}T12:00:00`);
}

/** "ter 15/12" a partir de "2026-12-15". */
export function dataCurta(iso: string): string {
    const d = paraData(iso);
    return `${DIAS[d.getDay()]} ${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
}

/** "hoje", "amanhã" ou "qui 17/12". */
export function rotuloDia(data: string, hoje: string): string {
    if (data === hoje) return "hoje";
    const amanha = paraData(hoje);
    amanha.setDate(amanha.getDate() + 1);
    const ymd = `${amanha.getFullYear()}-${String(amanha.getMonth() + 1).padStart(2, "0")}-${String(amanha.getDate()).padStart(2, "0")}`;
    return data === ymd ? "amanhã" : dataCurta(data);
}

/** "IC · 2 de 6 · reunião ter 15/12". */
export function resumoRoadmap(r: RoadmapAberto): string {
    const base = `${r.nome} · ${r.feitas} de ${r.total}`;
    return r.proximaReuniao === null ? base : `${base} · reunião ${dataCurta(r.proximaReuniao)}`;
}

/** "09:00–12:00" ou "dia inteiro". */
export function horario(ev: EventoFoco): string {
    if (ev.inicio === null) return "dia inteiro";
    return ev.fim === null ? ev.inicio : `${ev.inicio}–${ev.fim}`;
}

/** "Agenda guardada de qui 17/12 10:05 (motivo)": deixa claro de quando é o que aparece. */
export function avisoCache(atualizadoEm: string, erro: string): string {
    return `Agenda guardada de ${dataCurta(atualizadoEm.slice(0, 10))} ${atualizadoEm.slice(11, 16)} (${erro})`;
}
