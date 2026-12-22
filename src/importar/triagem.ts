// Triagem: transforma uma conversa importada em PROPOSTAS de nota (nunca em nota).
//
// O LLM (haiku, sem tools) lê a conversa e devolve itens. Três proteções:
//   1. projeto numa lista fechada (slugs existentes + "pessoal");
//   2. cada item traz um TRECHO literal da conversa, e o código confere que ele existe
//      no arquivo raw/ — quem inventa uma decisão não tem de onde citar;
//   3. o texto vai como dado não confiável, com os delimitadores neutralizados.
// O que passa vira proposta na fila de revisão de sempre: só entra no vault com [x].

import { addProject, getProject, listProjects } from "../vault/projects.js";
import { projectDir } from "../vault/paths.js";
import { proporPropostas, type ItemProposta } from "../vault/revisao.js";
import { neutralizarDelimitadoresNaoConfiaveis } from "../vault/sugestoes.js";
import type { Origem } from "./conversa.js";
import { lerRaw, marcarTriada, rotuloOrigem } from "./raw.js";

export const PROJETO_PESSOAL = "pessoal";

/** Teto do texto enviado ao LLM. Começo + fim: a decisão costuma fechar no final. */
export const MAX_CARACTERES = 60_000;
const CARACTERES_INICIO = 15_000;

/** Mais que isso numa conversa só é sinal de que o modelo está resumindo, não triando. */
export const MAX_ITENS = 5;
/** Trecho curto demais ("sim", "ok") casa com qualquer conversa e não prova nada. */
export const MIN_TRECHO = 20;

export function truncar(texto: string): string {
    if (texto.length <= MAX_CARACTERES) return texto;
    const fim = MAX_CARACTERES - CARACTERES_INICIO;
    const omitidos = texto.length - MAX_CARACTERES;
    return `${texto.slice(0, CARACTERES_INICIO)}\n\n[... ${omitidos} caracteres omitidos ...]\n\n${texto.slice(-fim)}`;
}

/** Para comparar o trecho: sem diferença de maiúsculas, espaços e marcação simples. */
function normalizar(texto: string): string {
    return texto.toLowerCase().replace(/[*_`>]/g, "").replace(/\s+/g, " ").trim();
}

export type ContextoTriagem = {
    conversa: { origem: Origem; id: string; titulo: string; atualizada: string };
    projetos: { slug: string; nome: string }[];
    /** Conversa (truncada), com os delimitadores de dado não confiável neutralizados. */
    texto: string;
};

export function contextoTriagem(origem: Origem, id: string): ContextoTriagem {
    const { entrada, texto } = lerRaw(origem, id);
    const projetos = listProjects()
        .filter((p) => p.status !== "arquivado" && p.slug !== PROJETO_PESSOAL)
        .map((p) => ({ slug: p.slug, nome: p.nome }));
    projetos.push({ slug: PROJETO_PESSOAL, nome: "Pessoal (sobre o Heitor, fora de qualquer projeto)" });

    return {
        conversa: { origem, id, titulo: entrada.titulo, atualizada: entrada.atualizada },
        projetos,
        texto: neutralizarDelimitadoresNaoConfiaveis(truncar(texto)),
    };
}

export type ItemTriado = { projeto: string; item: ItemProposta };
export type ItemRejeitado = { titulo: string; motivos: string[] };

/** Confere a resposta do LLM contra a conversa real e a lista de projetos. */
export function validarTriagem(
    input: unknown,
    textoConversa: string,
    slugs: ReadonlySet<string>,
): { aceitos: ItemTriado[]; rejeitados: ItemRejeitado[] } {
    if (!Array.isArray(input)) {
        return { aceitos: [], rejeitados: [{ titulo: "(resposta)", motivos: ["não é um array"] }] };
    }

    const conversaNormalizada = normalizar(textoConversa);
    const aceitos: ItemTriado[] = [];
    const rejeitados: ItemRejeitado[] = [];

    input.forEach((raw: unknown, position) => {
        const item = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
        const str = (key: string): string => (typeof item[key] === "string" ? (item[key] as string).trim() : "");
        const titulo = str("titulo") || `(item ${position + 1})`;
        const motivos: string[] = [];

        if (position >= MAX_ITENS) motivos.push(`passou do limite de ${MAX_ITENS} itens por conversa`);
        const projeto = str("projeto");
        if (!slugs.has(projeto)) motivos.push(`projeto "${projeto}" não existe`);
        const tipo = item["tipo"];
        if (tipo !== "decisao" && tipo !== "aprendizado") motivos.push('tipo não é "decisao" nem "aprendizado"');
        if (str("titulo").length === 0) motivos.push("sem título");
        if (str("conteudo").length === 0) motivos.push("sem conteúdo");

        const trecho = str("trecho");
        if (trecho.length < MIN_TRECHO) {
            motivos.push(`trecho de evidência ausente ou curto (mínimo ${MIN_TRECHO} caracteres)`);
        } else if (!conversaNormalizada.includes(normalizar(trecho))) {
            motivos.push("o trecho citado não aparece na conversa");
        }

        if (motivos.length > 0) {
            rejeitados.push({ titulo, motivos });
            return;
        }
        aceitos.push({
            projeto,
            item: {
                tipo: tipo as ItemProposta["tipo"],
                titulo: str("titulo"),
                conteudo: str("conteudo"),
                porque: str("porque") || undefined,
            },
        });
    });

    return { aceitos, rejeitados };
}

/** O projeto `pessoal` nasce na primeira vez que a triagem acha algo que é dele. */
function garantirProjetoPessoal(): void {
    if (getProject(PROJETO_PESSOAL) !== null) return;
    addProject({
        slug: PROJETO_PESSOAL,
        nome: "Pessoal",
        repo: projectDir(PROJETO_PESSOAL), // não há repositório de código: aponta para a própria pasta
        ritmo: "livre",
    });
}

export type ResultadoTriagem = {
    propostas: number;
    jaPendentes: number;
    rejeitados: ItemRejeitado[];
    porProjeto: Record<string, number>;
};

/**
 * Valida a resposta do LLM, registra as propostas e marca a conversa como triada.
 * Itens rejeitados não impedem a marcação: tentar de novo gastaria o modelo para
 * provavelmente reinventar o mesmo item sem evidência.
 */
export async function aplicarTriagem(origem: Origem, id: string, input: unknown): Promise<ResultadoTriagem> {
    const { entrada, texto } = lerRaw(origem, id);
    const slugs = new Set(listProjects().filter((p) => p.status !== "arquivado").map((p) => p.slug));
    slugs.add(PROJETO_PESSOAL);

    const { aceitos, rejeitados } = validarTriagem(input, texto, slugs);

    const porProjeto = new Map<string, ItemProposta[]>();
    for (const { projeto, item } of aceitos) {
        const rodape = `\n\n---\n_Origem: conversa importada (${rotuloOrigem(origem)}) "${entrada.titulo}",`
            + ` atualizada em ${entrada.atualizada.slice(0, 10)}. Fonte bruta: \`${entrada.arquivo}\`._`;
        const lista = porProjeto.get(projeto) ?? [];
        lista.push({ ...item, conteudo: `${item.conteudo}${rodape}` });
        porProjeto.set(projeto, lista);
    }

    if (porProjeto.has(PROJETO_PESSOAL)) {
        garantirProjetoPessoal();
    }

    let propostas = 0;
    let jaPendentes = 0;
    const contagem: Record<string, number> = {};
    for (const [slug, itens] of porProjeto) {
        // avancarCursor: false — conversa importada não é o log do projeto (ver revisao.ts).
        const resultado = await proporPropostas(slug, itens, { avancarCursor: false });
        propostas += resultado.adicionadas.length;
        jaPendentes += resultado.jaPendentes;
        contagem[slug] = resultado.adicionadas.length;
    }

    marcarTriada(origem, id, propostas);
    return { propostas, jaPendentes, rejeitados, porProjeto: contagem };
}
