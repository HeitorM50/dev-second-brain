// Liga cada nota de um projeto ao hub do projeto (`projetos/<slug>/projeto.md`).
//
// Por que existe: no grafo do Obsidian uma aresta só nasce de um [[wikilink]]. Os
// escritores do motor (decisões, logs, roadmaps, estado, sugestões) gravavam notas sem
// link nenhum, então cada nota nova entrava órfã e o grafo parou de crescer. Com um
// rodapé apontando para o hub, cada projeto vira um aglomerado e toda nota nova é uma
// aresta nova.
//
// Por que roda dentro do commit, e não em cada escritor: toda escrita no vault passa
// por `commitVault`. Garantir o link ali cobre os escritores atuais e os futuros, e
// conserta as notas antigas no primeiro commit. É idempotente: nota que já tem o link
// não é tocada.

import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { projectsDir } from "./paths.js";

const HUB = "projeto.md";
const ESTADO = "estado.md";

/** Linha de rodapé que liga uma nota ao hub do projeto. */
export function rodapeProjeto(slug: string, nome: string): string {
    return `Projeto: [[projetos/${slug}/projeto|${nome}]]`;
}

/** Nome legível do projeto: o `nome:` do frontmatter do hub, ou o próprio slug. */
function nomeDoProjeto(hubPath: string, slug: string): string {
    const match = /^nome:\s*(.+)$/m.exec(readFileSync(hubPath, "utf-8"));
    const nome = match?.[1]?.trim().replace(/^["']|["']$/g, "");
    return nome !== undefined && nome.length > 0 ? nome : slug;
}

function notasDoProjeto(dir: string): string[] {
    const notas: string[] = [];
    for (const nome of readdirSync(dir)) {
        const caminho = join(dir, nome);
        if (statSync(caminho).isDirectory()) {
            notas.push(...notasDoProjeto(caminho));
        } else if (nome.endsWith(".md")) {
            notas.push(caminho);
        }
    }
    return notas;
}

/**
 * Acrescenta o rodapé de projeto às notas que ainda não linkam o hub.
 * Devolve quantas notas foram alteradas.
 */
export function garantirLinksDeProjeto(): number {
    const raiz = projectsDir();
    if (!existsSync(raiz)) {
        return 0;
    }

    let alteradas = 0;
    for (const slug of readdirSync(raiz)) {
        const dir = join(raiz, slug);
        const hub = join(dir, HUB);
        if (!statSync(dir).isDirectory() || !existsSync(hub)) {
            continue;
        }
        const alvo = `[[projetos/${slug}/projeto`;
        const rodape = rodapeProjeto(slug, nomeDoProjeto(hub, slug));

        // O hub aponta para o estado, que o Início.md já linka: assim o aglomerado do
        // projeto se liga ao resto do grafo em vez de virar uma ilha.
        const estado = join(dir, ESTADO);
        const textoHub = readFileSync(hub, "utf-8");
        if (existsSync(estado) && !textoHub.includes(`[[projetos/${slug}/estado`)) {
            const sep = textoHub.endsWith("\n") ? "" : "\n";
            writeFileSync(hub, `${textoHub}${sep}\nEstado atual: [[projetos/${slug}/estado]]\n`, "utf-8");
            alteradas += 1;
        }

        for (const nota of notasDoProjeto(dir)) {
            // estado.md fica limpo: ele é injetado em toda sessão e vai no prompt do
            // resumo — um rodapé ali seria ruído repetido em todo lugar.
            if (nota === hub || nota === estado) {
                continue;
            }
            const texto = readFileSync(nota, "utf-8");
            if (texto.includes(alvo)) {
                continue; // já ligada (inclusive por um link escrito à mão)
            }
            const sep = texto.length === 0 || texto.endsWith("\n") ? "" : "\n";
            writeFileSync(nota, `${texto}${sep}\n---\n${rodape}\n`, "utf-8");
            alteradas += 1;
        }
    }
    return alteradas;
}
