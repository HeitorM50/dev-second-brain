// Estado das Runs do /orquestrar (arquivos JSON em runsDir). Sem "obsidian".
import { readdir, readFile } from "node:fs/promises";
import { basename, join } from "node:path";

export const FASES = ["planejar", "aprovar", "executar", "verificar", "revisar", "entregar"] as const;
export type Fase = (typeof FASES)[number];

export const ROTULO_FASE: Record<Fase, string> = {
    planejar: "Planejar",
    aprovar: "Aprovar",
    executar: "Executar",
    verificar: "Verificar",
    revisar: "Revisar",
    entregar: "Entregar",
};

export type EventoRun = { em: string; tipo: string; texto: string };

export type RunEstado = {
    titulo: string;
    repo: string;
    status: string;
    fase: string;
    resumo: string;
    atualizadaEm: string;
    decisoes: Array<{ id: string; titulo: string; status: string }>;
    eventos: EventoRun[];
};

function texto(v: unknown): string {
    return typeof v === "string" ? v : "";
}

/** Valida o JSON de uma Run campo a campo: arquivo meio escrito ou de outra versão não derruba o card. */
export function interpretarRun(json: unknown): RunEstado | null {
    if (typeof json !== "object" || json === null || Array.isArray(json)) return null;
    const o = json as Record<string, unknown>;
    if (typeof o.repo !== "string" || typeof o.status !== "string") return null;
    const lista = (v: unknown): Record<string, unknown>[] =>
        Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => typeof x === "object" && x !== null) : [];
    return {
        titulo: texto(o.titulo) || texto(o.objetivo) || "(Run sem título)",
        repo: o.repo,
        status: o.status,
        fase: texto(o.fase),
        resumo: texto(o.resumo),
        atualizadaEm: texto(o.atualizada_em),
        decisoes: lista(o.decisoes).map((d) => ({ id: texto(d.id), titulo: texto(d.titulo), status: texto(d.status) })),
        eventos: lista(o.eventos).map((e) => ({ em: texto(e.em), tipo: texto(e.tipo), texto: texto(e.texto) })),
    };
}

/** Lê todas as Runs da pasta; arquivo ilegível é ignorado, pasta inexistente vira lista vazia. */
export async function lerRuns(dir: string): Promise<RunEstado[]> {
    let nomes: string[];
    try {
        nomes = await readdir(dir);
    } catch {
        return [];
    }
    const runs: RunEstado[] = [];
    for (const nome of nomes) {
        if (!nome.endsWith(".json")) continue;
        try {
            const run = interpretarRun(JSON.parse(await readFile(join(dir, nome), "utf-8")));
            if (run !== null) runs.push(run);
        } catch {
            // JSON quebrado: pula
        }
    }
    return runs;
}

/** O campo `repo` da Run às vezes é "dono/nome": comparo só o último pedaço, sem caixa. */
function normalizarRepo(s: string): string {
    return (s.split("/").filter(Boolean).pop() ?? "").trim().toLowerCase();
}

/** A Run pertence ao projeto se `repo` bate com o slug ou com o nome da pasta do repo (D5). */
export function runDoProjeto(run: RunEstado, slug: string, repoPath: string): boolean {
    const alvo = normalizarRepo(run.repo);
    return alvo !== "" && (alvo === slug.toLowerCase() || alvo === basename(repoPath).toLowerCase());
}

/** A Run mais recente com status "ativa" do projeto, ou null. */
export function escolherRun(runs: RunEstado[], slug: string, repoPath: string): RunEstado | null {
    const candidatas = runs.filter((r) => r.status === "ativa" && runDoProjeto(r, slug, repoPath));
    // Datas ISO com mesmo fuso ordenam como texto; sem data vai para o fim.
    candidatas.sort((a, b) => (b.atualizadaEm || "").localeCompare(a.atualizadaEm || ""));
    return candidatas[0] ?? null;
}

/** Decisões que esperam o Heitor: `gate` e `proposta`. */
export function decisoesPendentes(run: RunEstado): number {
    return run.decisoes.filter((d) => d.status === "gate" || d.status === "proposta").length;
}

export function ultimosEventos(run: RunEstado, n = 3): EventoRun[] {
    return run.eventos.slice(-n).reverse();
}

/** Posição da fase na trilha (-1 se desconhecida). */
export function indiceFase(fase: string): number {
    return FASES.indexOf(fase as Fase);
}
