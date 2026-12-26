// Mantém o `estado.md` em dia com o log de quem não passa pelo hook de fim de sessão.
//
// O hook `session-end` reescreve o estado, mas workers do Orca e outras CLIs só chamam
// `brain log`. Projetos tocados só por eles ficavam em "recém-registrado" para sempre.
// Aqui um job diário acha esses projetos, o modelo resume o log novo, e este módulo confere
// e grava. Uma chamada por projeto por dia, em vez de uma por entrada de log.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { estadoEhDoSistema, estadoPodeReceber, gravarCarimboEstado, lerCarimbos, readEstado, writeEstado } from "./estado.js";
import { commitVault } from "./git.js";
import { withLockSync } from "./lock.js";
import { internalDir } from "./paths.js";
import { buildEstadoModelo, getProject, listProjects, type Project } from "./projects.js";
import { lerEntradasLog, type EntradaLog } from "./revisao.js";
import { neutralizarDelimitadoresNaoConfiaveis } from "./sugestoes.js";

/** O precheck do Orca morre em 300 s; o que passar do teto fica para o dia seguinte. */
export const MAX_PROJETOS_POR_RODADA = 4;
const MAX_ENTRADAS = 15;
const MAX_CORPO = 2_000;
const SECOES = ["## Onde parei", "## Próximo passo", "## Em aberto"];

/** O que o modelo recebeu: até quando ia o log e como estava o estado naquele momento. */
type Visto = { ate: string; estado: string };

function vistoPath(): string {
    return join(internalDir(), "estado-visto.json");
}

function lerVistos(): Record<string, Visto> {
    try {
        const dados: unknown = JSON.parse(readFileSync(vistoPath(), "utf-8"));
        return typeof dados === "object" && dados !== null ? (dados as Record<string, Visto>) : {};
    } catch {
        return {};
    }
}

function gravarVistos(vistos: Record<string, Visto>): void {
    mkdirSync(internalDir(), { recursive: true });
    writeFileSync(vistoPath(), `${JSON.stringify(vistos, null, 2)}\n`, "utf-8");
}

/** Dia e hora do log são locais, por isso a string vai sem "Z". */
function instante(entrada: EntradaLog): Date {
    return new Date(`${entrada.dia}T${entrada.hora}:00`);
}

function exigirProjeto(slug: string): Project {
    const project = getProject(slug);
    if (project === null) {
        throw new Error(`Projeto "${slug}" não encontrado.`);
    }
    return project;
}

/** Projeto novo, nunca atualizado, ou estado que o próprio sistema escreveu. À mão, não. */
function podeReescrever(project: Project, estado: string): boolean {
    return estado.trim() === "" || estado.trim() === buildEstadoModelo(project.nome).trim()
        || estadoEhDoSistema(project.slug);
}

/** Projetos com log mais novo que o estado. Estado escrito ou editado à mão fica de fora. */
export function projetosComEstadoAtrasado(max = MAX_PROJETOS_POR_RODADA): string[] {
    return listProjects()
        .filter((project) => project.status !== "arquivado")
        .filter((project) => {
            const ultima = lerEntradasLog(project.slug).at(-1);
            const estado = readEstado(project.slug) ?? "";
            return ultima !== undefined
                && estadoPodeReceber(project, estado, instante(ultima))
                && podeReescrever(project, estado);
        })
        .map((project) => project.slug)
        .slice(0, max);
}

/** Texto para o modelo: estado atual e entradas de log depois do carimbo. */
export function contextoEstado(slug: string): string {
    const project = exigirProjeto(slug);
    const estado = readEstado(slug) ?? "";
    const carimbo = lerCarimbos()[slug];
    const novas = lerEntradasLog(slug)
        .filter((entrada) => carimbo === undefined || instante(entrada) > new Date(carimbo))
        .slice(-MAX_ENTRADAS);
    const ultima = novas.at(-1);
    if (ultima === undefined) {
        throw new Error(`Não há log novo em "${slug}".`);
    }

    gravarVistos({ ...lerVistos(), [slug]: { ate: instante(ultima).toISOString(), estado } });

    return neutralizarDelimitadoresNaoConfiaveis([
        `Projeto: ${project.nome} (${slug})`,
        "",
        "=== ESTADO ATUAL ===",
        estado.trim() || "(vazio)",
        "",
        "=== LOG NOVO ===",
        ...novas.map((e) => `## ${e.dia} ${e.hora} · ${e.titulo}\n${e.corpo.slice(0, MAX_CORPO)}\n`),
    ].join("\n"));
}

/**
 * Confere e grava o estado que o modelo escreveu. Devolve `false`, sem gravar, se uma sessão
 * reescreveu o estado enquanto o modelo pensava: ela sabe mais que o log.
 */
export function gravarEstadoDoLog(slug: string, markdown: string): boolean {
    exigirProjeto(slug);
    const faltando = SECOES.filter((secao) => !markdown.split(/\r?\n/).some((linha) => linha.trim() === secao));
    if (faltando.length > 0) {
        throw new Error(`Estado recusado, faltam seções: ${faltando.join(", ")}.`);
    }

    // A mesma trava do hook de fim de sessão.
    const gravou = withLockSync(`projeto-${slug}`, () => {
        const { [slug]: visto, ...outros } = lerVistos();
        if (visto === undefined) {
            throw new Error(`Rode "brain estado contexto ${slug}" antes de gravar.`);
        }
        gravarVistos(outros);
        if ((readEstado(slug) ?? "") !== visto.estado) {
            return false;
        }
        writeEstado(slug, `${markdown.trim()}\n`);
        // Carimba com o que o modelo VIU, não com agora: log que chegou no meio segue pendente.
        gravarCarimboEstado(slug, new Date(visto.ate));
        return true;
    }, { timeoutMs: 60_000 });

    if (gravou) {
        commitVault(`estado(${slug}): atualizado pelo log`);
    }
    return gravou;
}
