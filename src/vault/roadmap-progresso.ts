// Marca no roadmap da semana as tarefas que os commits e o log provam que foram feitas.
//
// Sem isto, 23 tarefas ficaram 0% marcadas em 4 semanas, inclusive as feitas: ninguém volta ao
// arquivo para marcar. O modelo aponta a tarefa e a prova; o código confere se a prova existe
// NAQUELE ciclo, e é só ele que escreve. Sem prova válida, a tarefa continua aberta.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { commitVault } from "./git.js";
import { withLockSync } from "./lock.js";
import { internalDir, projectDir } from "./paths.js";
import { getProject, listProjects, type Project } from "./projects.js";
import { calcularCiclo, commitsNoIntervalo, roadmapPathParaCiclo, type CicloReuniao } from "./ritual.js";

export type ItemProgresso = { indice: number; provas: string[] };
type Prova = { id: string; texto: string };
type Visto = { arquivo: string; hash: string; provas: string[] };

const ABERTA = /^(\s*[-*+]\s+)\[\s\]\s+(.+)$/;
/** Aberta, mas com prova: foi marcada aqui e alguém desmarcou. A palavra dessa pessoa vale mais. */
const DESMARCADA = /\((?:commit|log) [^)]*\)\s*$/;
const ENTRADA_LOG = /^## (\d{2}:\d{2}) · (.+)$/;
const MAX_TEXTO_PROVA = 1_200;

const hashDe = (texto: string): string => createHash("sha256").update(texto).digest("hex");

function lerJson<T>(nome: string): Record<string, T> {
    try {
        const dados: unknown = JSON.parse(readFileSync(join(internalDir(), nome), "utf-8"));
        return typeof dados === "object" && dados !== null ? (dados as Record<string, T>) : {};
    } catch {
        return {};
    }
}

function gravarJson(nome: string, dados: unknown): void {
    mkdirSync(internalDir(), { recursive: true });
    writeFileSync(join(internalDir(), nome), `${JSON.stringify(dados, null, 2)}\n`, "utf-8");
}

/** O ciclo cujo roadmap é `semana-<segunda>.md`. O dia da reunião varia, então procura na semana. */
function cicloDaSemana(reuniao: string, segunda: string): CicloReuniao {
    const [ano, mes, dia] = segunda.split("-").map(Number);
    for (let soma = 0; soma < 14; soma++) {
        const ciclo = calcularCiclo(reuniao, new Date(ano ?? 0, (mes ?? 1) - 1, (dia ?? 1) + soma, 12));
        if (ciclo.segundaDoCiclo === segunda) {
            return ciclo;
        }
    }
    throw new Error(`Semana inválida: "${segunda}". Use a segunda-feira, AAAA-MM-DD.`);
}

/** O título raramente diz tudo o que o commit entregou; a descrição e os arquivos completam. */
function corpoDoCommit(repo: string, hash: string): string {
    try {
        return execFileSync("git", ["-C", repo, "show", "--name-only", "--format=%b%nArquivos:", hash], {
            encoding: "utf-8",
            stdio: ["ignore", "pipe", "ignore"],
        }).trim().slice(0, MAX_TEXTO_PROVA);
    } catch {
        return "";
    }
}

function provasDoCiclo(project: Project, ciclo: CicloReuniao, agora: Date): Prova[] {
    // O próprio dia da próxima reunião ainda pertence a esta semana de trabalho.
    const fimCiclo = new Date(ciclo.proximaReuniao.getTime() + 86_400_000 - 1);
    const ate = agora < fimCiclo ? agora : fimCiclo;
    const provas = commitsNoIntervalo(project.repo, ciclo.inicioPosReuniao, ate).commits
        .map((c) => ({ id: c.hash, texto: `${c.mensagem}\n${corpoDoCommit(project.repo, c.hash)}`.trim() }));

    const dir = join(projectDir(project.slug), "log");
    for (const nome of existsSync(dir) ? readdirSync(dir).sort() : []) {
        const dia = /^(\d{4}-\d{2}-\d{2})\.md$/.exec(nome)?.[1];
        if (dia === undefined) continue;
        for (const bloco of readFileSync(join(dir, nome), "utf-8").split(/^(?=## \d{2}:\d{2} · )/m)) {
            const [cabecalho = "", ...corpo] = bloco.split("\n");
            const m = ENTRADA_LOG.exec(cabecalho.trim());
            if (m === null) continue;
            const quando = new Date(`${dia}T${m[1]}:00`);
            if (quando >= ciclo.inicioPosReuniao && quando <= ate) {
                provas.push({
                    id: `${dia} ${m[1]}`,
                    texto: `${m[2]}\n${corpo.join("\n").replace(/\n---\nProjeto:[\s\S]*$/, "").trim().slice(0, MAX_TEXTO_PROVA)}`,
                });
            }
        }
    }
    return provas;
}

function lerAberta(linha: string): RegExpExecArray | null {
    return DESMARCADA.test(linha) ? null : ABERTA.exec(linha);
}

function tarefasAbertas(markdown: string): string[] {
    return markdown.split("\n").flatMap((linha) => lerAberta(linha)?.[2] ?? []);
}

function preparar(slug: string, agora: Date, semana?: string): { arquivo: string; texto: string; provas: Prova[] } {
    const project = getProject(slug);
    if (project?.reuniao === undefined) {
        throw new Error(`Projeto "${slug}" não existe ou não tem "reuniao".`);
    }
    const ciclo = semana === undefined
        ? calcularCiclo(project.reuniao, agora) : cicloDaSemana(project.reuniao, semana);
    const arquivo = roadmapPathParaCiclo(slug, ciclo.segundaDoCiclo);
    if (!existsSync(arquivo)) {
        throw new Error(`Não há roadmap da semana ${ciclo.segundaDoCiclo} em "${slug}".`);
    }
    return { arquivo, texto: readFileSync(arquivo, "utf-8"), provas: provasDoCiclo(project, ciclo, agora) };
}

/** Projetos com tarefa aberta e prova que ainda não foi avaliada. */
export function projetosComProgresso(agora = new Date()): string[] {
    const avaliadas = lerJson<string>("progresso.json");
    return listProjects().filter((p) => p.status === "ativo" && p.reuniao !== undefined).filter((p) => {
        try {
            const { arquivo, texto, provas } = preparar(p.slug, agora);
            return tarefasAbertas(texto).length > 0 && provas.length > 0
                && avaliadas[p.slug] !== marca(arquivo, provas.map((x) => x.id));
        } catch {
            return false; // sem roadmap nesta semana
        }
    }).map((p) => p.slug);
}

function marca(arquivo: string, ids: string[]): string {
    return hashDe([arquivo, ...[...ids].sort()].join("\n"));
}

/** JSON para o modelo: tarefas abertas e provas do ciclo. Guarda o que ele viu. */
export function contextoProgresso(slug: string, opcoes: { agora?: Date; semana?: string | undefined } = {}): string {
    const { arquivo, texto, provas } = preparar(slug, opcoes.agora ?? new Date(), opcoes.semana);
    const visto: Visto = { arquivo, hash: hashDe(texto), provas: provas.map((p) => p.id) };
    gravarJson("progresso-visto.json", { ...lerJson<Visto>("progresso-visto.json"), [slug]: visto });
    return JSON.stringify({
        tarefas: tarefasAbertas(texto).map((t, indice) => ({ indice, texto: t })),
        provas,
    }, null, 2);
}

/** Marca as tarefas cujas provas TODAS existem no que o modelo viu. Devolve quantas marcou. */
export function gravarProgresso(slug: string, itens: ItemProgresso[]): number {
    const marcadas = withLockSync("ritual", () => {
        const { [slug]: visto, ...outros } = lerJson<Visto>("progresso-visto.json");
        if (visto === undefined) {
            throw new Error(`Rode "brain progresso contexto ${slug}" antes de gravar.`);
        }
        gravarJson("progresso-visto.json", outros);

        const texto = readFileSync(visto.arquivo, "utf-8");
        if (hashDe(texto) !== visto.hash) {
            return 0; // editado enquanto o modelo pensava: a próxima rodada vê a versão nova
        }

        const conhecidas = new Set(visto.provas);
        const validas = new Map(itens
            .filter((i) => i.provas.length > 0 && i.provas.every((p) => conhecidas.has(p)))
            .map((i) => [i.indice, i.provas]));
        let indice = -1;
        let feitas = 0;
        const novo = texto.split("\n").map((linha) => {
            const m = lerAberta(linha);
            if (m === null) return linha;
            indice += 1;
            const provas = validas.get(indice);
            if (provas === undefined) return linha;
            feitas += 1;
            const rotulos = provas.map((p) => (p.includes(" ") ? `log ${p}` : `commit ${p}`));
            return `${m[1]}[x] ${m[2]} (${rotulos.join(", ")})`;
        }).join("\n");

        if (feitas > 0) {
            const tmp = join(dirname(visto.arquivo), `.progresso.${process.pid}.tmp`);
            writeFileSync(tmp, novo, "utf-8");
            renameSync(tmp, visto.arquivo);
        }
        gravarJson("progresso.json", { ...lerJson<string>("progresso.json"), [slug]: marca(visto.arquivo, visto.provas) });
        return feitas;
    });
    if (marcadas > 0) {
        commitVault(`roadmap(${slug}): ${marcadas} tarefa(s) marcada(s) com prova`);
    }
    return marcadas;
}
