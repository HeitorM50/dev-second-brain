// Agente revisor: decide no lugar do Heitor o que entra no vault.
//
// A fila `revisao-pendente.md` recebe propostas de nota de dois lugares (revisão do
// log e importação de conversas). Antes, só andava quando o Heitor marcava [x]. Desde
// 2026-12-22 quem marca é um segundo LLM (sonnet, sem tools), com um prompt de
// REVISOR — diferente do que propôs, para não aprovar o próprio texto por inércia.
//
// O código continua sendo o porteiro: só aceita ids que estavam no contexto, só
// "aprovar"/"descartar", exige motivo, e grava cada decisão num registro auditável
// (`.brain/revisao-agente.log`) para dar para entender depois por que algo sumiu.
// Proposta que o agente esquecer fica na fila e volta na próxima rodada.

import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { internalDir, projectDir } from "./paths.js";
import { getProject } from "./projects.js";
import {
    aplicarRevisao,
    listarPropostasPendentes,
    type AcoesPorId,
    type Proposta,
    type ResultadoAplicar,
} from "./revisao.js";
import { neutralizarDelimitadoresNaoConfiaveis } from "./sugestoes.js";
import { isTipoRelacao, type Relacao, type TipoRelacao } from "./relacao.js";
import { readWikiSources } from "./wiki.js";

/** Teto por chamada: o revisor compara as propostas entre si, e lista longa piora isso. */
export const MAX_POR_RODADA = 15;
/** Quanto da nota "parecida" o revisor vê para julgar duplicata. */
const MAX_TRECHO_PARECIDA = 1_500;

export function registroPath(): string {
    return join(internalDir(), "revisao-agente.log");
}

/**
 * Teto de projetos por rodada: o precheck do Orca morre em 300 s e o sonnet leva
 * 30–60 s por projeto. O que passar fica para a próxima rodada.
 */
export const MAX_SLUGS_POR_RODADA = 4;

/** Slugs com propostas esperando o revisor, na ordem em que aparecem. */
export function slugsComPendentes(max = MAX_SLUGS_POR_RODADA): string[] {
    return [...new Set(listarPropostasPendentes().map((p) => p.slug))].slice(0, max);
}

function lerParecida(proposta: Proposta): { fonte: string; texto: string } | null {
    if (proposta.parecidaCom === undefined) return null;
    const path = join(projectDir(proposta.slug), proposta.parecidaCom);
    if (!existsSync(path)) return { fonte: proposta.parecidaCom, texto: "(arquivo não encontrado)" };
    return { fonte: proposta.parecidaCom, texto: readFileSync(path, "utf-8").slice(0, MAX_TRECHO_PARECIDA) };
}

export type ContextoRevisor = {
    projeto: { slug: string; nome: string };
    /** Títulos das notas que já existem: o revisor descarta o que repete uma delas. */
    notasExistentes: string[];
    propostas: {
        id: string;
        tipo: Proposta["tipo"];
        titulo: string;
        conteudo: string;
        porque: string | null;
        parecidaCom: { fonte: string; texto: string } | null;
    }[];
};

export function contextoRevisor(slug: string, max = MAX_POR_RODADA): ContextoRevisor {
    const project = getProject(slug);
    if (project === null) {
        throw new Error(`Projeto "${slug}" não encontrado.`);
    }
    const propostas = listarPropostasPendentes()
        .filter((p) => p.slug === slug)
        .slice(0, max)
        .map((p) => ({
            id: p.id,
            tipo: p.tipo,
            titulo: p.titulo,
            conteudo: p.conteudo,
            porque: p.porque ?? null,
            parecidaCom: lerParecida(p),
        }));
    return {
        projeto: { slug, nome: project.nome },
        notasExistentes: readWikiSources(slug).notas.map((n) => n.titulo),
        propostas,
    };
}

/** O JSON que vai para o prompt, com os delimitadores de dado não confiável neutralizados. */
export function contextoRevisorTexto(slug: string): string {
    return neutralizarDelimitadoresNaoConfiaveis(JSON.stringify(contextoRevisor(slug), null, 2));
}

export type DecisaoAgente = {
    id: string;
    acao: "aprovar" | "descartar";
    motivo: string;
    /** Como a proposta aprovada muda a nota de `parecidaCom`, a única que o agente leu. */
    relacao?: TipoRelacao;
    /** Aprendizado que vale para outros projetos. */
    geral?: true;
};

export function validarDecisoes(
    input: unknown,
    idsDoContexto: ReadonlySet<string>,
): { decisoes: DecisaoAgente[]; ignoradas: string[] } {
    const decisoes: DecisaoAgente[] = [];
    const ignoradas: string[] = [];
    if (!Array.isArray(input)) {
        return { decisoes, ignoradas: ["resposta não é um array"] };
    }
    const vistos = new Set<string>();
    for (const raw of input as unknown[]) {
        const item = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
        const id = typeof item["id"] === "string" ? item["id"] : "";
        const acao = item["acao"];
        const motivo = typeof item["motivo"] === "string" ? item["motivo"].trim() : "";
        if (!idsDoContexto.has(id)) {
            ignoradas.push(`${id || "(sem id)"}: não estava entre as propostas enviadas`);
        } else if (vistos.has(id)) {
            ignoradas.push(`${id}: decidido duas vezes; vale a primeira`);
        } else if (acao !== "aprovar" && acao !== "descartar") {
            ignoradas.push(`${id}: ação "${String(acao)}" inválida`);
        } else if (motivo.length === 0) {
            ignoradas.push(`${id}: sem motivo`); // sem motivo não há como auditar depois
        } else {
            vistos.add(id);
            const relacao = item["relacao"];
            const geral = acao === "aprovar" && item["geral"] === true ? { geral: true as const } : {};
            // Relação inválida não derruba a decisão: só não marca nada.
            if (relacao === undefined || relacao === null) {
                decisoes.push({ id, acao, motivo, ...geral });
            } else if (acao === "aprovar" && isTipoRelacao(relacao)) {
                decisoes.push({ id, acao, motivo, relacao, ...geral });
            } else {
                ignoradas.push(`${id}: relação "${String(relacao)}" ignorada`);
                decisoes.push({ id, acao, motivo, ...geral });
            }
        }
    }
    return { decisoes, ignoradas };
}

export type ResultadoRevisor = ResultadoAplicar & { ignoradas: string[]; semDecisao: number };

/** Valida a resposta do agente, aplica e registra cada decisão com o motivo. */
export function aplicarDecisoesDoAgente(slug: string, input: unknown, agora = new Date()): ResultadoRevisor {
    // Relê a fila na hora de aplicar: entre o contexto e agora, o `revisar aplicar`
    // agendado pode ter processado algo — id que sumiu não pode virar erro.
    const pendentes = new Map(listarPropostasPendentes().filter((p) => p.slug === slug).map((p) => [p.id, p]));
    const { decisoes, ignoradas } = validarDecisoes(input, new Set(pendentes.keys()));

    const acoes: AcoesPorId = new Map(decisoes.map((d) => [d.id, d.acao]));
    const relacoes = new Map<string, Relacao>();
    for (const { id, relacao } of decisoes) {
        const nota = pendentes.get(id)?.parecidaCom;
        if (relacao === undefined) continue;
        if (nota === undefined) ignoradas.push(`${id}: relação sem nota parecida`);
        else relacoes.set(id, { nota, tipo: relacao });
    }
    // Só aprendizado: decisão é sempre de um projeto, mesmo quando parece boa para todos.
    const gerais = new Set(decisoes.filter((d) => d.geral === true && pendentes.get(d.id)?.tipo === "aprendizado").map((d) => d.id));
    const resultado = acoes.size > 0 ? aplicarRevisao(acoes, relacoes, gerais) : { aprovadas: [], descartadas: [], erros: [] };

    const path = registroPath();
    mkdirSync(dirname(path), { recursive: true });
    const quando = agora.toISOString();
    for (const d of decisoes) {
        const titulo = pendentes.get(d.id)?.titulo ?? "";
        appendFileSync(path, `${quando}\t${slug}\t${d.id}\t${d.acao}\t${titulo}\t${d.motivo}${d.relacao !== undefined ? ` [${d.relacao} ${pendentes.get(d.id)?.parecidaCom ?? "?"}]` : ""}${gerais.has(d.id) ? " [geral]" : ""}\n`, "utf-8");
    }

    return { ...resultado, ignoradas, semDecisao: pendentes.size - decisoes.length };
}
