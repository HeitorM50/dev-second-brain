import { readHealth, type ComponentHealth } from "../../health.js";
import { contradicoes } from "../../vault/conferir.js";
import { esfriando, type EsfriandoItem } from "../../vault/atividade.js";
import { conferirInterno } from "../../vault/estado-interno.js";
import { readEstado } from "../../vault/estado.js";
import { commitVault } from "../../vault/git.js";
import { painelPath, renderSection } from "../../vault/painel.js";
import { escapeMarkdownInline } from "./hoje.js";
import { isRitmoLivre, listProjects } from "../../vault/projects.js";

const PRAZO_CONFERENCIA_MS = 15_000;
const MS_24H = 24 * 60 * 60 * 1000;

export const description = "Atualiza as seções automáticas do painel Início.md no vault.";

function printUsage(stream: NodeJS.WriteStream): void {
    stream.write(
        [
            "Uso:",
            "  brain painel",
            "",
        ].join("\n"),
    );
}

function formatRitmo(ritmoDias: number): string {
    if (!Number.isFinite(ritmoDias)) {
        return "livre";
    }
    switch (ritmoDias) {
        case 1:
            return "diario";
        case 7:
            return "semanal";
        case 14:
            return "quinzenal";
        case 30:
            return "mensal";
        default:
            return `${ritmoDias}d`;
    }
}

function formatDias(item: EsfriandoItem): string {
    if (item.dias === null) {
        return item.erro !== undefined ? `sem atividade (${item.erro})` : "sem atividade";
    }
    if (item.dias === 0) {
        return "hoje";
    }
    if (item.dias === 1) {
        return "1 dia";
    }
    return `${item.dias} dias`;
}

function extractProximoPasso(estadoMarkdown: string | null): string | null {
    if (estadoMarkdown === null) {
        return null;
    }

    const lines = estadoMarkdown.split(/\r?\n/);
    let inSection = false;

    for (const rawLine of lines) {
        const trimmed = rawLine.trim();
        if (!inSection) {
            if (/^##\s+Pr[oó]ximo passo\s*$/i.test(trimmed)) {
                inSection = true;
            }
            continue;
        }

        if (/^#{1,6}\s+/.test(trimmed)) {
            break;
        }

        if (trimmed.length === 0) {
            continue;
        }

        if (/^(?:[-*+]|\d+[.)])\s+\[[xX]\](?:\s|$)/.test(trimmed)) {
            continue;
        }

        const cleaned = trimmed
            .replace(/^[-*+]\s+\[\s\]\s+/, "")
            .replace(/^\d+[.)]\s+\[\s\]\s+/, "")
            .replace(/^[-*+]\s+/, "")
            .replace(/^\d+[.)]\s+/, "")
            .trim();

        if (cleaned.length > 0) {
            return cleaned;
        }
    }

    return null;
}

function formatTimestamp(iso: string): string {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) {
        return iso;
    }
    const pad2 = (n: number): string => String(n).padStart(2, "0");
    const y = String(date.getFullYear()).padStart(4, "0");
    const m = pad2(date.getMonth() + 1);
    const d = pad2(date.getDate());
    const hh = pad2(date.getHours());
    const mm = pad2(date.getMinutes());
    return `${y}-${m}-${d} ${hh}:${mm}`;
}

function buildProjetosSection(items: EsfriandoItem[]): string {
    const lines = ["## Projetos ativos", ""];
    if (items.length === 0) {
        lines.push("Nenhum projeto ativo registrado.");
        return lines.join("\n");
    }

    // Projetos de ritmo livre (descobertos sozinhos) viram uma linha compacta: o link
    // existe (navegação e grafo), mas não ocupam a lista com dezenas de repos.
    const livres = items.filter((item) => isRitmoLivre(item.project));
    for (const item of items.filter((i) => !isRitmoLivre(i.project))) {
        const { slug, nome } = item.project;
        const link = `[[projetos/${slug}/estado|${nome}]]`;
        const diasText = formatDias(item);
        const proximo = extractProximoPasso(readEstado(slug));
        const sufixo = proximo !== null ? ` · ${proximo}` : "";
        lines.push(`- ${link} — ${diasText}${sufixo}`);
    }

    if (livres.length > 0) {
        const links = livres.map(({ project }) => `[[projetos/${project.slug}/estado|${project.nome}]]`);
        lines.push("", `Descobertos (sem ritmo): ${links.join(" · ")}`);
    }

    const linha = linhaConferencia(items);
    if (linha !== null) {
        lines.push("", linha);
    }

    return lines.join("\n");
}

/** Uma linha com os projetos cujo estado o repositório desmente, ou `null` se não houver nenhum. */
function linhaConferencia(items: EsfriandoItem[]): string | null {
    const projetos = listProjects();
    const limite = Date.now() + PRAZO_CONFERENCIA_MS;
    const partes = items.flatMap(({ project }) => {
        const n = contradicoes(project, limite, projetos).length;
        return n > 0 ? [`${escapeMarkdownInline(project.nome)} (${n})`] : [];
    });
    return partes.length > 0 ? `Estado que não bate com o repositório: ${partes.join(" · ")} — \`brain conferir\`` : null;
}

function buildEsfriandoSection(items: EsfriandoItem[]): string {
    const lines = ["## Esfriando", ""];
    const atrasados = items.filter((item) => item.atrasado);

    if (atrasados.length === 0) {
        lines.push("Nenhum projeto esfriando.");
        return lines.join("\n");
    }

    for (const item of atrasados) {
        const { slug, nome, ritmoDias } = item.project;
        const link = `[[projetos/${slug}/estado|${nome}]]`;
        const diasNum = item.dias ?? 0;
        const unidade = diasNum === 1 ? "dia" : "dias";
        lines.push(`- ${link} — ${diasNum} ${unidade} (ritmo: ${formatRitmo(ritmoDias)})`);
    }

    return lines.join("\n");
}

function isFailOver24h(entry: ComponentHealth, agoraMs: number): boolean {
    if (entry.ok) {
        return false;
    }
    const atMs = new Date(entry.at).getTime();
    if (Number.isNaN(atMs)) {
        return false;
    }
    return agoraMs - atMs > MS_24H;
}

function buildSaudeSection(agora: Date): string {
    const lines = ["## Saúde", ""];
    conferirInterno();
    const snapshot = readHealth();
    const entries = Object.entries(snapshot);

    if (entries.length === 0) {
        lines.push("Nenhum registro de saúde.");
        return lines.join("\n");
    }

    const agoraMs = agora.getTime();
    entries.sort(([nameA, a], [nameB, b]) => {
        const critA = isFailOver24h(a, agoraMs) ? 0 : a.ok ? 2 : 1;
        const critB = isFailOver24h(b, agoraMs) ? 0 : b.ok ? 2 : 1;
        if (critA !== critB) {
            return critA - critB;
        }
        return nameA.localeCompare(nameB);
    });

    for (const [component, info] of entries) {
        const quando = formatTimestamp(info.at);
        const detail = info.detail !== undefined && info.detail.trim().length > 0
            ? ` — ${info.detail.trim()}`
            : "";

        if (isFailOver24h(info, agoraMs)) {
            lines.push(`- **${component}: FALHA (>24h)** (${quando})${detail}`);
        } else {
            const status = info.ok ? "ok" : "falha";
            lines.push(`- ${component}: ${status} (${quando})${detail}`);
        }
    }

    return lines.join("\n");
}

/** Reescreve as seções de projetos, esfriando e saúde. Quem chama faz o commit do vault. */
export function atualizarSecoesDoPainel(agora: Date): void {
    const items = esfriando(agora);
    renderSection("projetos", buildProjetosSection(items));
    renderSection("esfriando", buildEsfriandoSection(items));
    renderSection("saude", buildSaudeSection(agora));
}

export async function run(args: string[]): Promise<number> {
    if (args.includes("--help") || args.includes("-h")) {
        printUsage(process.stdout);
        return 0;
    }

    if (args.length > 0) {
        process.stderr.write(`Argumento inesperado: "${args[0]}".\n`);
        printUsage(process.stderr);
        return 2;
    }

    atualizarSecoesDoPainel(new Date());
    commitVault("painel: atualiza");
    process.stdout.write(`Painel atualizado em ${painelPath()}.\n`);
    return 0;
}
