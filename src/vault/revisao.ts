// Ciclo "captura automática, revisão depois" do log dos projetos.
//
// O log (`projetos/<slug>/log/AAAA-MM-DD.md`) é rascunho. Um agente LÊ o log novo e PROPÕE
// decisões e aprendizados; as propostas viram checkboxes em `revisao-pendente.md`. Só o
// que for aprovado (`[x]`) vira nota permanente. Desde 2026-12-22 quem aprova é o agente
// revisor (`revisao-agente.ts`), não o Heitor; marcar à mão continua funcionando.
//
// Estado em disco (tudo dentro do vault):
//   - `.brain/revisao.json`        cursor por projeto: até onde o log já foi revisado
//   - `.brain/propostas/<id>.json` o detalhe de cada proposta (a linha do checkbox é só o resumo)
//   - `revisao-pendente.md`        as propostas, uma seção `## <slug>` por projeto
//
// O formato da linha é lido pelo hook de início de sessão (`brain hook session-start`),
// que mostra a seção `## <slug>` ao Claude: não mude sem mudar o hook junto.

import { createHash } from "node:crypto";
import {
    existsSync,
    mkdirSync,
    readFileSync,
    readdirSync,
    renameSync,
    rmSync,
    writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

import { findNearestNotes } from "../revisao-similares.js";
import { saveNote } from "../notes.js";
import { getSearchable } from "../store.js";
import { commitVault } from "./git.js";
import { conferirInterno, exigirInternoValido, gravarInterno, lerInterno } from "./estado-interno.js";
import { lerJson } from "./json-interno.js";
import { withLockSync } from "./lock.js";
import { renderSection } from "./painel.js";
import { brainHome, internalDir, isValidSlug, projectDir } from "./paths.js";
import { getProject, listProjects } from "./projects.js";
import { readEstado } from "./estado.js";
import type { Relacao } from "./relacao.js";
import type { VaultConfig } from "../vaults.js";

// ---------------------------------------------------------------------------
// Tipos e caminhos
// ---------------------------------------------------------------------------

export type TipoProposta = "decisao" | "aprendizado";

export type ItemProposta = {
    tipo: TipoProposta;
    titulo: string;
    conteudo: string;
    porque?: string | undefined;
};

export type Proposta = ItemProposta & {
    id: string;
    slug: string;
    parecidaCom?: string | undefined;
    criadoEm: string;
};

export type EntradaLog = {
    /** `AAAA-MM-DD` do arquivo de log. */
    dia: string;
    /** `HH:MM` do cabeçalho. */
    hora: string;
    titulo: string;
    corpo: string;
    /** Posição da entrada dentro do arquivo do dia (0, 1, 2…). */
    indice: number;
};

/**
 * Até onde o log foi revisado: `entradas` já revistas no arquivo de `dia` e tudo antes dele.
 * `dia: ""` quer dizer "nada revisado ainda" (só existe `visto`, gravado por `contexto`).
 */
type Posicao = { dia: string; entradas: number };

type RegistroCursor = Posicao & { visto?: Posicao };

const NOME_TRAVA = "revisao";
const PASTA_POR_TIPO: Record<TipoProposta, string> = {
    decisao: "decisoes",
    aprendizado: "aprendizados",
};
const ROTULO_POR_TIPO: Record<TipoProposta, string> = {
    decisao: "decisão",
    aprendizado: "aprendizado",
};

/**
 * Acima disto a nota existente é "muito parecida" e a proposta ganha a anotação.
 * Não é medido — só sinaliza, nunca descarta; quem julga é o Heitor. Ajustável por ambiente.
 */
export const LIMIAR_COSSENO = Number(process.env["REVISAO_LIMIAR_COSSENO"] ?? 0.75);
/** No plano B (palavra-chave): fração mínima dos termos do título presentes na nota. */
export const LIMIAR_COBERTURA = Number(process.env["REVISAO_LIMIAR_COBERTURA"] ?? 0.6);

function pendentePath(): string {
    return join(brainHome(), "revisao-pendente.md");
}

function propostasDir(): string {
    return join(internalDir(), "propostas");
}

function propostaPath(id: string): string {
    return join(propostasDir(), `${id}.json`);
}

function escreverAtomico(destino: string, conteudo: string): void {
    mkdirSync(dirname(destino), { recursive: true });
    const tmp = `${destino}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`;
    try {
        writeFileSync(tmp, conteudo, "utf-8");
        renameSync(tmp, destino);
    } catch (error) {
        rmSync(tmp, { force: true });
        throw error;
    }
}

// ---------------------------------------------------------------------------
// Log e cursor
// ---------------------------------------------------------------------------

const CABECALHO_ENTRADA = /^## (\d{2}:\d{2}) · (.*)$/;

/** Todas as entradas do log de um projeto, da mais antiga para a mais nova. */
export function lerEntradasLog(slug: string): EntradaLog[] {
    const dir = join(projectDir(slug), "log");
    if (!existsSync(dir)) {
        return [];
    }

    const arquivos = readdirSync(dir)
        .filter((nome) => /^\d{4}-\d{2}-\d{2}\.md$/.test(nome))
        .sort();

    const entradas: EntradaLog[] = [];
    for (const arquivo of arquivos) {
        const dia = arquivo.slice(0, -3);
        const linhas = readFileSync(join(dir, arquivo), "utf-8").replace(/\r\n/g, "\n").split("\n");

        let atual: { hora: string; titulo: string; corpo: string[] } | null = null;
        let indice = 0;
        const fechar = (): void => {
            if (atual !== null) {
                entradas.push({
                    dia,
                    hora: atual.hora,
                    titulo: atual.titulo.trim(),
                    corpo: atual.corpo.join("\n").trim(),
                    indice,
                });
                indice++;
            }
        };

        for (const linha of linhas) {
            const cabecalho = CABECALHO_ENTRADA.exec(linha);
            if (cabecalho !== null) {
                fechar();
                atual = { hora: cabecalho[1] ?? "", titulo: cabecalho[2] ?? "", corpo: [] };
            } else if (atual !== null) {
                atual.corpo.push(linha);
            }
        }
        fechar();
    }
    return entradas;
}

function lerCursor(): Record<string, RegistroCursor> {
    return lerInterno<Record<string, RegistroCursor>>("revisao.json") ?? {};
}

function gravarCursor(cursor: Record<string, RegistroCursor>): void {
    gravarInterno("revisao.json", cursor);
}

/** Negativo se `a` vem antes de `b`, 0 se iguais, positivo se `a` vem depois. */
function compararPosicoes(a: Posicao, b: Posicao): number {
    if (a.dia !== b.dia) {
        return a.dia < b.dia ? -1 : 1;
    }
    return a.entradas - b.entradas;
}

function ehNova(entrada: EntradaLog, cursor: Posicao | undefined): boolean {
    if (cursor === undefined) {
        return true;
    }
    if (entrada.dia !== cursor.dia) {
        return entrada.dia > cursor.dia;
    }
    return entrada.indice >= cursor.entradas;
}

/** Posição logo depois da última entrada existente, ou `null` se o log está vazio. */
function posicaoAtual(entradas: EntradaLog[]): Posicao | null {
    const ultima = entradas[entradas.length - 1];
    return ultima === undefined ? null : { dia: ultima.dia, entradas: ultima.indice + 1 };
}

/** Entradas de log mais novas que o cursor do projeto. */
export function entradasNovas(slug: string): EntradaLog[] {
    const registro = lerCursor()[slug];
    return lerEntradasLog(slug).filter((entrada) => ehNova(entrada, registro));
}

/** Slugs dos projetos (menos os arquivados) com entradas de log depois do cursor. */
export function projetosComNovidade(): string[] {
    return listProjects()
        .filter((projeto) => projeto.status !== "arquivado")
        .map((projeto) => projeto.slug)
        .filter((slug) => entradasNovas(slug).length > 0);
}

// ---------------------------------------------------------------------------
// Contexto para o agente
// ---------------------------------------------------------------------------

function tituloDaNota(arquivo: string, nomeArquivo: string): string {
    const texto = readFileSync(arquivo, "utf-8").replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "");
    const titulo = /^#\s+(.+?)\s*$/m.exec(texto);
    return titulo?.[1] ?? nomeArquivo.replace(/\.md$/, "");
}

function titulosExistentes(slug: string, pasta: string): string[] {
    const dir = join(projectDir(slug), pasta);
    if (!existsSync(dir)) {
        return [];
    }
    return readdirSync(dir)
        .filter((nome) => nome.endsWith(".md"))
        .sort()
        .map((nome) => tituloDaNota(join(dir, nome), nome));
}

/**
 * Markdown que o agente lê para propor: o log novo, os títulos já registrados (para não
 * repetir) e o `estado.md`. Anota em `visto` até onde o log foi lido, para que o `propor`
 * avance o cursor só até aí — entradas escritas enquanto o agente trabalha não se perdem.
 */
export function montarContexto(slug: string): string {
    if (getProject(slug) === null) {
        throw new Error(`Projeto "${slug}" não encontrado.`);
    }

    const todas = lerEntradasLog(slug);
    const cursor = lerCursor();
    const registro = cursor[slug];
    const novas = todas.filter((entrada) => ehNova(entrada, registro));

    const atual = posicaoAtual(todas);
    if (atual !== null) {
        withLockSync(NOME_TRAVA, () => {
            const recente = lerCursor();
            const base = recente[slug] ?? { dia: "", entradas: 0 };
            recente[slug] = { ...base, visto: atual };
            gravarCursor(recente);
        });
    }

    const partes: string[] = [`# Revisão do log — ${slug}`, ""];

    partes.push("## Log novo", "");
    if (novas.length === 0) {
        partes.push("(nenhuma entrada nova)", "");
    }
    for (const entrada of novas) {
        partes.push(`### ${entrada.dia} ${entrada.hora} · ${entrada.titulo}`, "");
        if (entrada.corpo.length > 0) {
            partes.push(entrada.corpo, "");
        }
    }

    partes.push("## Notas que já existem (não proponha de novo)", "");
    for (const pasta of Object.values(PASTA_POR_TIPO)) {
        partes.push(`### ${pasta}/`);
        const titulos = titulosExistentes(slug, pasta);
        partes.push(...(titulos.length === 0 ? ["(nenhuma)"] : titulos.map((titulo) => `- ${titulo}`)), "");
    }

    partes.push("## estado.md", "");
    const estado = readEstado(slug)?.trim() ?? "";
    partes.push(estado.length > 0 ? estado : "(vazio)", "");

    return partes.join("\n");
}

// ---------------------------------------------------------------------------
// revisao-pendente.md
// ---------------------------------------------------------------------------

type Marca = "pendente" | "aprovada" | "descartada";

type LinhaProposta = { indice: number; id: string; marca: Marca };

// `- [ ] decisão: <título> — <porquê> <!-- id:<id> -->`, aceitando `~~…~~` em volta.
const LINHA_PROPOSTA = /^\s*(~~)?\s*- \[(.)\]\s+(.*?)\s*<!--\s*id:([A-Za-z0-9_-]+)\s*-->\s*(~~)?\s*$/;

function classificarLinhas(linhas: string[]): LinhaProposta[] {
    const encontradas: LinhaProposta[] = [];
    linhas.forEach((linha, indice) => {
        const m = LINHA_PROPOSTA.exec(linha);
        if (m === null) {
            return;
        }
        const riscada = m[1] !== undefined || (m[3] ?? "").trimStart().startsWith("~~");
        const caixa = m[2] ?? " ";
        let marca: Marca = "pendente";
        if (riscada || caixa === "-") {
            marca = "descartada";
        } else if (caixa === "x" || caixa === "X") {
            marca = "aprovada";
        }
        encontradas.push({ indice, id: m[4] ?? "", marca });
    });
    return encontradas;
}

function lerPendente(): string[] {
    return readFileSync(pendentePath(), "utf-8").replace(/\r\n/g, "\n").split("\n");
}

const CABECALHO_SECAO = /^##\s+(.+?)\s*$/;

/** Intervalo `[inicio, fim)` das linhas do corpo da seção `## <slug>`, ou `null`. */
function intervaloDaSecao(linhas: string[], slug: string): { cabecalho: number; fim: number } | null {
    const cabecalho = linhas.findIndex((linha) => CABECALHO_SECAO.exec(linha)?.[1] === slug);
    if (cabecalho === -1) {
        return null;
    }
    let fim = linhas.length;
    for (let i = cabecalho + 1; i < linhas.length; i++) {
        if (CABECALHO_SECAO.test(linhas[i] ?? "")) {
            fim = i;
            break;
        }
    }
    return { cabecalho, fim };
}

function inserirNaSecao(linhas: string[], slug: string, novas: string[]): string[] {
    const secao = intervaloDaSecao(linhas, slug);
    if (secao === null) {
        const resultado = [...linhas];
        while (resultado.length > 0 && resultado[resultado.length - 1] === "") {
            resultado.pop();
        }
        if (resultado.length > 0) {
            resultado.push("");
        }
        resultado.push(`## ${slug}`, ...novas, "");
        return resultado;
    }

    let ultimaComTexto = secao.cabecalho;
    for (let i = secao.cabecalho + 1; i < secao.fim; i++) {
        if ((linhas[i] ?? "").trim().length > 0) {
            ultimaComTexto = i;
        }
    }
    const resultado = [...linhas];
    resultado.splice(ultimaComTexto + 1, 0, ...novas);
    return resultado;
}

/** Remove as linhas indicadas e, se uma seção ficar sem nada além de linhas em branco, a seção toda. */
function removerLinhas(linhas: string[], remover: Set<number>): string[] {
    const descartar = new Set(remover);

    let cabecalho = -1;
    const fecharSecao = (fim: number): void => {
        if (cabecalho === -1) {
            return;
        }
        let houveRemocao = false;
        let sobrouConteudo = false;
        for (let i = cabecalho + 1; i < fim; i++) {
            if (remover.has(i)) {
                houveRemocao = true;
            } else if ((linhas[i] ?? "").trim().length > 0) {
                sobrouConteudo = true;
            }
        }
        if (houveRemocao && !sobrouConteudo) {
            for (let i = cabecalho; i < fim; i++) {
                descartar.add(i);
            }
        }
    };

    linhas.forEach((linha, indice) => {
        if (CABECALHO_SECAO.test(linha)) {
            fecharSecao(indice);
            cabecalho = indice;
        }
    });
    fecharSecao(linhas.length);

    return linhas.filter((_, indice) => !descartar.has(indice));
}

// ---------------------------------------------------------------------------
// Painel
// ---------------------------------------------------------------------------

/** Reescreve a seção `revisao` do painel com a contagem de propostas esperando. */
export function atualizarPainel(): void {
    const arquivo = pendentePath();
    const esperando = existsSync(arquivo)
        ? classificarLinhas(lerPendente()).filter((linha) => linha.marca === "pendente").length
        : 0;

    const texto = esperando === 0
        ? "Nenhuma proposta esperando revisão."
        : `${esperando} ${esperando === 1 ? "proposta esperando" : "propostas esperando"} revisão — [[revisao-pendente]]`;

    renderSection("revisao", ["## Revisão", "", texto].join("\n"));
}

// ---------------------------------------------------------------------------
// Propor
// ---------------------------------------------------------------------------

function normalizarTipo(bruto: unknown): TipoProposta | null {
    if (typeof bruto !== "string") {
        return null;
    }
    const tipo = bruto.trim().toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
    return tipo === "decisao" || tipo === "aprendizado" ? tipo : null;
}

/** Valida o JSON do stdin antes de gravar qualquer coisa. */
export function validarItens(bruto: unknown): ItemProposta[] {
    if (!Array.isArray(bruto)) {
        throw new Error("O JSON de entrada deve ser uma lista: [{ tipo, titulo, conteudo, porque? }].");
    }

    return bruto.map((item: unknown, posicao) => {
        const n = posicao + 1;
        if (typeof item !== "object" || item === null || Array.isArray(item)) {
            throw new Error(`Item ${n} inválido: esperado um objeto.`);
        }
        const campos = item as Record<string, unknown>;

        const tipo = normalizarTipo(campos["tipo"]);
        if (tipo === null) {
            throw new Error(`Item ${n} inválido: "tipo" deve ser "decisao" ou "aprendizado".`);
        }
        const titulo = typeof campos["titulo"] === "string" ? campos["titulo"].trim() : "";
        if (titulo.length === 0) {
            throw new Error(`Item ${n} inválido: "titulo" não pode ser vazio.`);
        }
        const conteudo = typeof campos["conteudo"] === "string" ? campos["conteudo"].trim() : "";
        if (conteudo.length === 0) {
            throw new Error(`Item ${n} inválido: "conteudo" não pode ser vazio.`);
        }
        const porque = typeof campos["porque"] === "string" ? campos["porque"].trim() : "";

        return porque.length > 0 ? { tipo, titulo, conteudo, porque } : { tipo, titulo, conteudo };
    });
}

/** Id curto e estável: o mesmo título/tipo no mesmo projeto sempre dá o mesmo id. */
export function idDaProposta(slug: string, tipo: TipoProposta, titulo: string): string {
    const normalizado = titulo.toLowerCase().replace(/\s+/g, " ").trim();
    return createHash("sha1").update(`${slug}\n${tipo}\n${normalizado}`).digest("hex").slice(0, 8);
}

/** Uma linha só, sem marcadores que quebrariam o comentário do id. */
function emUmaLinha(texto: string, max: number): string {
    const limpo = texto.replace(/<!--|-->/g, "").replace(/\s+/g, " ").trim();
    return limpo.length > max ? `${limpo.slice(0, max - 1).trimEnd()}…` : limpo;
}

function linhaDaProposta(proposta: Proposta): string {
    const resumo = emUmaLinha(proposta.porque ?? proposta.conteudo, 140);
    const parecida = proposta.parecidaCom !== undefined
        ? ` (parecida com: ${emUmaLinha(proposta.parecidaCom, 120)})`
        : "";
    return `- [ ] ${ROTULO_POR_TIPO[proposta.tipo]}: ${emUmaLinha(proposta.titulo, 140)} — ${resumo}${parecida} <!-- id:${proposta.id} -->`;
}

/**
 * Para cada título, a nota existente "muito parecida" (ou `undefined`). Usa a mesma busca do
 * `review_decisions`; se o Ollama estiver fora, `findNearestNotes` cai no plano B por palavra-chave.
 * Qualquer falha aqui só tira a anotação — nunca impede a proposta.
 */
async function buscarParecidas(slug: string, titulos: string[]): Promise<(string | undefined)[]> {
    const vazio = titulos.map(() => undefined);
    try {
        const searchable = getSearchable(slug);
        if (searchable.chunks.length === 0 || titulos.length === 0) {
            return vazio;
        }
        const { lexicalFallback, neighbours } = await findNearestNotes(searchable, titulos);
        return neighbours.map((vizinhas) => {
            const melhor = vizinhas[0];
            if (melhor === undefined) {
                return undefined;
            }
            const parecida = lexicalFallback
                ? melhor.coverage >= LIMIAR_COBERTURA
                : melhor.cosine >= LIMIAR_COSSENO;
            return parecida ? melhor.source : undefined;
        });
    } catch (error) {
        const detalhe = error instanceof Error ? error.message : String(error);
        process.stderr.write(`[aviso] checagem de duplicata indisponível: ${detalhe}\n`);
        return vazio;
    }
}

export type ResultadoPropor = {
    adicionadas: Proposta[];
    jaPendentes: number;
    /** `false` quando não havia `visto` (nenhum `contexto` antes) ou ele não passava do cursor. */
    cursorAvancou: boolean;
};

/**
 * Registra propostas do agente: detalhe em `.brain/propostas/<id>.json`, linha em
 * `revisao-pendente.md`. Avança o cursor do projeto (também com lista vazia: "li e não
 * havia nada") e comita o vault.
 */
export type OpcoesPropor = {
    /**
     * `false` = não mexe no cursor da revisão de log. Para propostas que não vieram do
     * log do projeto (ex.: conversas importadas): sem isso, um propor de outra origem
     * consumiria o `visto` de um `contexto` da revisão em andamento e marcaria como
     * revistos logs de que nenhuma proposta saiu.
     */
    avancarCursor?: boolean;
};

export async function proporPropostas(
    slug: string,
    itens: ItemProposta[],
    opcoes: OpcoesPropor = {},
): Promise<ResultadoPropor> {
    if (!isValidSlug(slug) || getProject(slug) === null) {
        throw new Error(`Projeto "${slug}" não encontrado.`);
    }

    const parecidas = await buscarParecidas(slug, itens.map((item) => item.titulo));

    const resultado = withLockSync(NOME_TRAVA, (): ResultadoPropor => {
        exigirInternoValido("revisao.json"); // o cursor só anda no fim, depois de gravar as propostas
        const arquivo = pendentePath();
        let linhas = existsSync(arquivo)
            ? lerPendente()
            : ["# Revisão pendente", "", ""];

        const jaExistentes = new Set(classificarLinhas(linhas).map((linha) => linha.id));
        const adicionadas: Proposta[] = [];
        let jaPendentes = 0;

        itens.forEach((item, posicao) => {
            const id = idDaProposta(slug, item.tipo, item.titulo);
            if (jaExistentes.has(id)) {
                jaPendentes++;
                return;
            }
            jaExistentes.add(id);

            const proposta: Proposta = {
                ...item,
                id,
                slug,
                parecidaCom: parecidas[posicao],
                criadoEm: new Date().toISOString(),
            };
            adicionadas.push(proposta);
        });

        if (adicionadas.length > 0) {
            for (const proposta of adicionadas) {
                escreverAtomico(propostaPath(proposta.id), `${JSON.stringify(proposta, null, 2)}\n`);
            }
            linhas = inserirNaSecao(linhas, slug, adicionadas.map(linhaDaProposta));
            escreverAtomico(arquivo, linhas.join("\n"));
        }

        // Avança o cursor só até o que o agente realmente viu: o `visto` gravado pelo `contexto`.
        // O `visto` vale para UM propor — é consumido aqui, para um contexto antigo nunca ser
        // reaproveitado por um propor posterior. Sem `visto` (propor sem contexto antes) o cursor
        // não anda: marcar como revisto o que ninguém leu faria entradas sumirem do tem-novidade.
        // E o cursor nunca regride: vale o maior entre o que já estava e o visto.
        const cursor = lerCursor();
        const registro = cursor[slug];
        const visto = registro?.visto;
        let cursorAvancou = false;
        if (registro !== undefined && opcoes.avancarCursor !== false) {
            const atual: Posicao = { dia: registro.dia, entradas: registro.entradas };
            const novo = visto !== undefined && compararPosicoes(visto, atual) > 0 ? visto : atual;
            cursorAvancou = novo !== atual;
            cursor[slug] = { dia: novo.dia, entradas: novo.entradas };
            gravarCursor(cursor);
        }

        return { adicionadas, jaPendentes, cursorAvancou };
    });

    atualizarPainel();
    commitVault(`revisao(${slug}): ${resultado.adicionadas.length} proposta(s) para revisar`);
    return resultado;
}

// ---------------------------------------------------------------------------
// Aplicar / aprovar / descartar
// ---------------------------------------------------------------------------

export type ResultadoAplicar = {
    aprovadas: string[];
    descartadas: string[];
    /** Linhas que não puderam ser aplicadas e continuam no arquivo. */
    erros: string[];
};

/** `null`: não existe. `"ilegivel"`: existe, e a aprovação tem de esperar o reparo. */
function lerProposta(id: string): Proposta | "ilegivel" | null {
    const lido = lerJson(propostaPath(id), "objeto");
    if (lido.tipo === "invalido") {
        conferirInterno();
        return "ilegivel";
    }
    return lido.tipo === "valido" ? lido.dados as Proposta : null;
}

function corpoDaNota(proposta: Proposta): string {
    const porque = proposta.porque?.trim() ?? "";
    return porque.length > 0
        ? `${proposta.conteudo.trim()}\n\n## Por quê\n\n${porque}`
        : proposta.conteudo.trim();
}

/** Grava a proposta aprovada em `decisoes/` ou `aprendizados/`, com o mesmo formato do `save_note`. */
function gravarNota(proposta: Proposta, relacao?: Relacao, geral = false): string | null {
    const dir = projectDir(proposta.slug);
    const config: VaultConfig = {
        sources: [dir],
        writeTo: join(dir, PASTA_POR_TIPO[proposta.tipo]),
    };
    const salva = saveNote(proposta.slug, config, proposta.titulo, corpoDaNota(proposta), { relacao, geral });
    if ("error" in salva) {
        return salva.error;
    }
    if (salva.aviso !== undefined) {
        process.stderr.write(`[aviso] ${proposta.titulo}: ${salva.aviso}\n`);
    }
    return null;
}

/** Propostas ainda sem marca na fila, com o detalhe completo (entrada do agente revisor). */
export function listarPropostasPendentes(): Proposta[] {
    if (!existsSync(pendentePath())) {
        return [];
    }
    return classificarLinhas(lerPendente())
        .filter((linha) => linha.marca === "pendente")
        .map((linha) => lerProposta(linha.id))
        .filter((proposta): proposta is Proposta => proposta !== null && proposta !== "ilegivel");
}

export type AcoesPorId = Map<string, "aprovar" | "descartar">;

/**
 * Processa `revisao-pendente.md`: `[x]` vira nota, `[-]` ou `~~riscada~~` é descartada, o resto
 * fica intacto. Com `acoes`, processa só aqueles ids (CLI `aprovar`/`descartar`) e ignora as marcas.
 */
export function aplicarRevisao(
    acoes?: AcoesPorId,
    relacoes?: ReadonlyMap<string, Relacao>,
    gerais?: ReadonlySet<string>,
): ResultadoAplicar {
    const vazio: ResultadoAplicar = { aprovadas: [], descartadas: [], erros: [] };
    if (!existsSync(pendentePath())) {
        if (acoes !== undefined && acoes.size > 0) {
            throw new Error(`Nenhuma proposta encontrada para: ${[...acoes.keys()].join(", ")}.`);
        }
        return vazio;
    }

    const resultado = withLockSync(NOME_TRAVA, (): ResultadoAplicar => {
        const linhas = lerPendente();
        const propostas = classificarLinhas(linhas);

        if (acoes !== undefined) {
            const conhecidos = new Set(propostas.map((linha) => linha.id));
            const faltando = [...acoes.keys()].filter((id) => !conhecidos.has(id));
            if (faltando.length > 0) {
                throw new Error(`Proposta(s) não encontrada(s) em revisao-pendente.md: ${faltando.join(", ")}.`);
            }
        }

        const remover = new Set<number>();
        const feito: ResultadoAplicar = { aprovadas: [], descartadas: [], erros: [] };

        for (const linha of propostas) {
            let decisao: "aprovar" | "descartar" | null = null;
            if (acoes !== undefined) {
                decisao = acoes.get(linha.id) ?? null;
            } else if (linha.marca === "aprovada") {
                decisao = "aprovar";
            } else if (linha.marca === "descartada") {
                decisao = "descartar";
            }
            if (decisao === null) {
                continue;
            }

            if (decisao === "descartar") {
                rmSync(propostaPath(linha.id), { force: true });
                remover.add(linha.indice);
                feito.descartadas.push(linha.id);
                continue;
            }

            const proposta = lerProposta(linha.id);
            if (proposta === "ilegivel") {
                feito.erros.push(`${linha.id}: detalhe da proposta ilegível; a linha fica na fila. Veja: brain saude reparar`);
                continue;
            }
            if (proposta === null) {
                // Sem o detalhe não há o que gravar. Se a nota já foi gravada numa rodada interrompida,
                // a linha é só resíduo; de qualquer forma deixá-la travaria o arquivo para sempre.
                feito.erros.push(`${linha.id}: detalhe da proposta não encontrado em .brain/propostas — linha removida sem gravar nota`);
                remover.add(linha.indice);
                continue;
            }

            const erro = gravarNota(proposta, relacoes?.get(linha.id), gerais?.has(linha.id));
            if (erro !== null) {
                feito.erros.push(`${linha.id}: ${erro}`);
                continue;
            }
            rmSync(propostaPath(linha.id), { force: true });
            remover.add(linha.indice);
            feito.aprovadas.push(linha.id);
        }

        if (remover.size > 0) {
            escreverAtomico(pendentePath(), removerLinhas(linhas, remover).join("\n"));
        }
        return feito;
    });

    atualizarPainel();
    if (resultado.aprovadas.length + resultado.descartadas.length > 0) {
        commitVault(
            `revisao: ${resultado.aprovadas.length} aprovada(s), ${resultado.descartadas.length} descartada(s)`,
        );
    }
    return resultado;
}
