// Quando uma decisão nova muda uma antiga, marca a antiga. Sem isso, as duas parecem valer.
//
// São dois casos, e a diferença importa:
//   substitui → nada da antiga vale mais: `status: superseded`, e a busca a rebaixa.
//   atualiza  → mudou só uma parte: a antiga segue ativa, mas passa a apontar para a nova.
// Marcar tudo como substituída esconderia o que ainda vale (ex.: trocar bge-m3 por bge-m3-q8
// não invalida os motivos de ter escolhido o bge-m3).

import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

import { dataLocal } from "../datas.js";
import { projectDir } from "./paths.js";

export type TipoRelacao = "substitui" | "atualiza";

/** `nota` é o caminho dentro do projeto, como a busca devolve: `decisoes/x.md`. */
export type Relacao = { nota: string; tipo: TipoRelacao };

export function isTipoRelacao(valor: unknown): valor is TipoRelacao {
    return valor === "substitui" || valor === "atualiza";
}

/**
 * Tira do corpo os avisos "Atualizada em parte por". Eles são para quem lê a nota no Obsidian;
 * na busca, o mesmo aviso já vem do cabeçalho (`atualizada_por`). Indexados, diluíam a nota
 * antiga: o Recall@1 do eval caiu de 70% para 63% com só duas notas marcadas.
 */
export function semAvisoDeRelacao(corpo: string): string {
    return corpo.replace(/\n\n> Atualizada em parte por \[\[[^\n]*/g, "");
}

/** Só notas escritas, direto na pasta: exclui `../`, e também o wiki, que é regerado. */
const NOTA_ESCRITA = /^(decisoes|aprendizados)\/[^/\\]+\.md$/;

function definirCampos(texto: string, campos: Record<string, string>): string {
    const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(texto);
    const linhas = match?.[1]?.split(/\r?\n/) ?? [];
    for (const [chave, valor] of Object.entries(campos)) {
        const nova = `${chave}: ${valor}`;
        const posicao = linhas.findIndex((linha) => linha.startsWith(`${chave}:`));
        if (posicao === -1) linhas.push(nova);
        else linhas[posicao] = nova;
    }
    const corpo = match === null ? `\n${texto}` : texto.slice(match[0].length);
    return `---\n${linhas.join("\n")}\n---\n${corpo}`;
}

/** Põe o aviso logo abaixo do título (ou no começo do corpo, se não houver título). */
function inserirAviso(texto: string, aviso: string): string {
    const titulo = /^# .*$/m.exec(texto);
    if (titulo !== null) {
        const fim = titulo.index + titulo[0].length;
        return `${texto.slice(0, fim)}\n\n${aviso}${texto.slice(fim)}`;
    }
    const cabecalho = /^---\r?\n[\s\S]*?\r?\n---\r?\n?/.exec(texto)?.[0] ?? "";
    return `${cabecalho}\n${aviso}\n${texto.slice(cabecalho.length)}`;
}

/** A busca mostra `<projeto>/decisoes/x.md`; aqui o projeto já é conhecido. */
function caminhoNoProjeto(slug: string, nota: string): string {
    const semRaiz = nota.replace(/^projetos\//, "");
    return semRaiz.startsWith(`${slug}/`) ? semRaiz.slice(slug.length + 1) : semRaiz;
}

/** Por que a relação não pode ser aplicada, ou `null`. Serve para conferir ANTES de gravar. */
export function problemaNaRelacao(slug: string, relacao: Relacao): string | null {
    const nota = caminhoNoProjeto(slug, relacao.nota);
    if (!NOTA_ESCRITA.test(nota)) {
        return `"${relacao.nota}" não é uma nota de decisoes/ ou aprendizados/ de ${slug}`;
    }
    return existsSync(join(projectDir(slug), nota)) ? null : `a nota "${relacao.nota}" não existe em ${slug}`;
}

/**
 * Marca a nota antiga. `notaNova` também é relativa ao projeto. Devolve o motivo se não der
 * (nunca lança): a nota nova já está gravada e não pode se perder por causa do vínculo.
 * Aplicar duas vezes dá no mesmo.
 */
export function aplicarRelacao(slug: string, relacao: Relacao, notaNova: string): string | null {
    const problema = problemaNaRelacao(slug, relacao);
    if (problema !== null) {
        return problema;
    }
    const nota = caminhoNoProjeto(slug, relacao.nota);
    if (nota === notaNova) {
        return "a nota não pode apontar para ela mesma";
    }
    const path = join(projectDir(slug), nota);

    try {
        const nome = basename(notaNova, ".md");
        let texto = readFileSync(path, "utf-8");
        if (relacao.tipo === "substitui") {
            texto = definirCampos(texto, { status: "superseded", superseded_by: nome });
        } else {
            const link = `[[projetos/${slug}/${notaNova.replace(/\.md$/, "")}|${nome}]]`;
            texto = definirCampos(texto, { atualizada_por: nome });
            if (!texto.includes(`Atualizada em parte por ${link}`)) {
                texto = inserirAviso(texto, `> Atualizada em parte por ${link} em ${dataLocal()}.`);
            }
        }
        const tmp = `${path}.${process.pid}.tmp`;
        writeFileSync(tmp, texto, "utf-8");
        renameSync(tmp, path);
        return null;
    } catch (error) {
        return error instanceof Error ? error.message : String(error);
    }
}
