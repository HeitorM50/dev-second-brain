import { withLockSync } from "./lock.js";
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { brainHome } from "./paths.js";

const SECTION_ID_PATTERN = /^[a-z0-9][a-z0-9_-]*$/i;

/** Caminho absoluto do painel principal (`<BRAIN_HOME>/Início.md`). */
export function painelPath(): string {
    return join(brainHome(), "Início.md");
}

function writeAtomic(targetPath: string, content: string): void {
    const dir = dirname(targetPath);
    mkdirSync(dir, { recursive: true });

    const tmpPath = join(
        dir,
        `.painel.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`,
    );

    try {
        writeFileSync(tmpPath, content, "utf-8");
        renameSync(tmpPath, targetPath);
    } catch (error) {
        if (existsSync(tmpPath)) {
            try {
                unlinkSync(tmpPath);
            } catch {
                // ignora erro de limpeza
            }
        }
        throw error;
    }
}

function normalizeSectionBody(markdown: string): string {
    const normalized = markdown.replace(/\r\n/g, "\n").replace(/^\n+/, "").replace(/\n+$/, "");
    return normalized.length > 0 ? `\n${normalized}\n` : "\n";
}

/**
 * Tipo de callout do Obsidian usado em cada seção do painel. Callout é sintaxe nativa
 * (`> [!tipo] Título`): vira uma caixa com ícone e cor do tema, inclusive no iPhone, onde
 * snippets CSS não chegam. `recolhido` gera `[!tipo]-`, que começa fechado.
 * Seções fora deste mapa continuam como Markdown puro.
 */
const CALLOUT_POR_SECAO: Record<string, { tipo: string; recolhido?: boolean }> = {
    hoje: { tipo: "todo" },
    projetos: { tipo: "abstract" },
    esfriando: { tipo: "warning" },
    sugestoes: { tipo: "tip" },
    revisao: { tipo: "question" },
    saude: { tipo: "info", recolhido: true },
};

/**
 * Converte o Markdown de uma seção (`## Título` + corpo) em callout. Função pura: não lê
 * nem grava nada. Se a seção não estiver no mapa ou não começar com `## `, devolve igual.
 */
export function comoCallout(id: string, markdown: string): string {
    const config = CALLOUT_POR_SECAO[id];
    const linhas = markdown.replace(/\r\n/g, "\n").replace(/^\n+/, "").replace(/\n+$/, "").split("\n");
    const titulo = /^##\s+(.+?)\s*$/.exec(linhas[0] ?? "");
    if (config === undefined || titulo === null) {
        return markdown;
    }

    // Linhas em branco logo após o título viram nada (o callout já separa o título do corpo).
    let corpo = linhas.slice(1);
    while (corpo.length > 0 && corpo[0]?.trim() === "") {
        corpo = corpo.slice(1);
    }

    const cabecalho = `> [!${config.tipo}]${config.recolhido === true ? "-" : ""} ${titulo[1]}`;
    // Linha vazia dentro do callout precisa ser ">" sozinho, senão o callout termina ali.
    return [cabecalho, ...corpo.map((linha) => (linha.trim() === "" ? ">" : `> ${linha}`))].join("\n");
}

/**
 * Atualiza (ou acrescenta ao final) a seção `<id>` em `Início.md` delimitada por
 * `<!-- brain:<id>:inicio -->` e `<!-- brain:<id>:fim -->`.
 * Todo conteúdo fora desses marcadores é preservado byte a byte.
 */
/**
 * Serializada entre processos pela trava "painel": duas atualizações simultâneas (por exemplo,
 * duas automações) não podem ler o mesmo arquivo e uma apagar a mudança da outra.
 */
export function renderSection(id: string, markdown: string): void {
    withLockSync("painel", () => renderSectionSemTrava(id, markdown));
}

function renderSectionSemTrava(id: string, markdown: string): void {
    const cleanId = id.trim();
    if (!SECTION_ID_PATTERN.test(cleanId)) {
        throw new Error(
            `ID de seção inválido "${id}": use apenas letras, dígitos, hífen e sublinhado.`,
        );
    }

    const targetPath = painelPath();
    const existing = existsSync(targetPath) ? readFileSync(targetPath, "utf-8") : "";

    const startMarker = `<!-- brain:${cleanId}:inicio -->`;
    const endMarker = `<!-- brain:${cleanId}:fim -->`;
    const inner = normalizeSectionBody(comoCallout(cleanId, markdown));

    const startIdx = existing.indexOf(startMarker);
    let updated: string;

    if (startIdx !== -1) {
        const afterStart = startIdx + startMarker.length;
        const endIdx = existing.indexOf(endMarker, afterStart);
        if (endIdx === -1) {
            throw new Error(
                `Marcador de abertura "${startMarker}" sem marcador de fechamento "${endMarker}" em ${targetPath}.`,
            );
        }

        const before = existing.slice(0, afterStart);
        const after = existing.slice(endIdx);
        updated = `${before}${inner}${after}`;
    } else {
        let separator = "";
        if (existing.length > 0) {
            if (existing.endsWith("\n\n")) {
                separator = "";
            } else if (existing.endsWith("\n")) {
                separator = "\n";
            } else {
                separator = "\n\n";
            }
        }

        updated = `${existing}${separator}${startMarker}${inner}${endMarker}\n`;
    }

    writeAtomic(targetPath, updated);
}
