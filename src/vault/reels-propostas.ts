// Propostas que os Reels geraram, no formato que a lateral do Obsidian consome.
//
// Duas fontes: `reels/propostas.md` no vault (skill, CLAUDE.md, hook…) e os itens
// pendentes que a avaliação criou na inbox do front-supremo (dicas de UI). A lateral
// só lista e marca: aplicar a proposta continua sendo trabalho do Heitor numa sessão
// (ou do /front-consolidar, no caso do laboratório).
//
// Concluir vira `[x]` e descartar vira `[-]`: a linha fica no arquivo como histórico e
// só some da lateral. A trava é própria ("reels-propostas") e curta: a trava "reels"
// fica minutos presa durante a análise do Gemini, e o clique na lateral não pode
// esperar isso. Quem precisa das duas (a avaliação) pega sempre "reels" antes.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { commitVault } from "./git.js";
import { withLockSync } from "./lock.js";
import { brainHome, expandHome } from "./paths.js";
import { gravarAtomico } from "./reels.js";

export const TRAVA_PROPOSTAS = "reels-propostas";
export const ARQUIVO_PROPOSTAS = "reels/propostas.md";

export type PropostaSetup = {
    id: string;
    tipo: string;
    titulo: string;
    porque: string;
    /** Nota do Reel, relativa ao vault (ex.: "reels/2026-12-21-ABC.md"). */
    nota: string | null;
};

export type PropostaFront = {
    /** Caminho absoluto do item na inbox do front-supremo. */
    arquivo: string;
    titulo: string;
    tipo: string;
    nota: string | null;
};

export type ListaPropostas = { setup: PropostaSetup[]; front: PropostaFront[] };

// - [ ] skill: Título — Por quê ([[reels/2026-12-21-ABC|Reel]]) <!-- id:1a2b3c4d -->
const LINHA = /^- \[( |x|X|-)\] ([^:\n]+): (.*?) — (.*?)(?: \(\[\[([^|\]]+)\|Reel\]\]\))? <!-- id:([0-9a-f]{8}) -->\s*$/;

/** O texto foi gravado com `textoLiteral` (barra antes da pontuação): tira as barras. */
function semEscape(texto: string): string {
    return texto.replace(/\\(.)/g, "$1");
}

export function pastaFrontSupremo(): string {
    return expandHome(process.env.BRAIN_FRONT_SUPREMO_DIR?.trim() || "~/Projects/front-supremo");
}

function lerSetup(): PropostaSetup[] {
    const caminho = join(brainHome(), ARQUIVO_PROPOSTAS);
    if (!existsSync(caminho)) return [];
    const itens: PropostaSetup[] = [];
    for (const linha of readFileSync(caminho, "utf-8").split(/\r?\n/)) {
        const m = LINHA.exec(linha);
        if (!m || m[1] !== " ") continue; // só as abertas aparecem na lateral
        itens.push({
            id: m[6]!,
            tipo: m[2]!.trim(),
            titulo: semEscape(m[3]!.trim()),
            porque: semEscape(m[4]!.trim()),
            nota: m[5] ? `${m[5]}.md` : null,
        });
    }
    return itens;
}

/** Converte o caminho absoluto da evidência numa nota do vault, se estiver dentro dele. */
function notaDoVault(absoluto: string): string | null {
    const rel = relative(brainHome(), absoluto);
    return rel && !rel.startsWith("..") && !rel.startsWith(sep) ? rel.split(sep).join("/") : null;
}

function lerFront(): PropostaFront[] {
    const inbox = join(pastaFrontSupremo(), "inbox");
    if (!existsSync(inbox)) return [];
    const itens: PropostaFront[] = [];
    for (const nome of readdirSync(inbox).sort()) {
        // Só os itens soltos: aceitos/ e rejeitados/ já foram decididos.
        if (!nome.endsWith(".md") || nome.startsWith("_") || nome === "README.md") continue;
        const arquivo = join(inbox, nome);
        const texto = readFileSync(arquivo, "utf-8");
        // Só o que os Reels mandaram e ainda está pendente.
        if (!/^- \*\*projeto:\*\* reels\b/m.test(texto) || !/^- \*\*status:\*\* pendente\b/m.test(texto)) continue;
        const evidencia = /^- arquivo: `([^`]+)`/m.exec(texto)?.[1];
        itens.push({
            arquivo,
            titulo: semEscape(/^# (.+)$/m.exec(texto)?.[1]?.trim() ?? nome),
            tipo: /^- \*\*tipo:\*\* (.+)$/m.exec(texto)?.[1]?.trim() ?? "",
            nota: evidencia ? notaDoVault(evidencia) : null,
        });
    }
    return itens;
}

export function listarPropostas(): ListaPropostas {
    return { setup: lerSetup(), front: lerFront() };
}

/** Fecha a linha de reels/propostas.md ligada a um Reel, se houver uma aberta. */
export function concluirDoReel(codigo: string, acao: "concluir" | "descartar"): void {
    for (const p of lerSetup()) {
        if (p.nota?.endsWith(`-${codigo}.md`)) marcarProposta(p.id, acao);
    }
}

/** Marca a proposta `id` de reels/propostas.md como concluída (`[x]`) ou descartada (`[-]`). */
export function marcarProposta(id: string, acao: "concluir" | "descartar"): void {
    if (!/^[0-9a-f]{8}$/.test(id)) throw new Error(`id inválido: ${id}`);
    withLockSync(TRAVA_PROPOSTAS, () => {
        const caminho = join(brainHome(), ARQUIVO_PROPOSTAS);
        if (!existsSync(caminho)) throw new Error(`Proposta ${id} não encontrada.`);
        const linhas = readFileSync(caminho, "utf-8").split("\n");
        const i = linhas.findIndex((linha) => LINHA.exec(linha)?.[6] === id);
        if (i < 0) throw new Error(`Proposta ${id} não encontrada.`);
        if (!linhas[i]!.startsWith("- [ ]")) return; // já decidida: não faz nada
        linhas[i] = linhas[i]!.replace(/^- \[ \]/, acao === "concluir" ? "- [x]" : "- [-]");
        gravarAtomico(caminho, linhas.join("\n"));
        commitVault(`reels: ${acao === "concluir" ? "conclui" : "descarta"} proposta ${id}`);
    });
}
