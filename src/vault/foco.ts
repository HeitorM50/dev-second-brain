// Card "Foco": o que o Heitor tem para fazer hoje, na semana e em aberto.
// O motor só LÊ (agenda via Orca, roadmaps, pendências) e monta um JSON; quem
// desenha é o plugin do Obsidian. O plano de estudo é escrito na agenda (pelo
// Claude); aqui nada é planejado, só mostrado.

export type ItemChecklist = { texto: string; feito: boolean };

export type EventoFoco = {
    data: string;
    inicio: string | null;
    fim: string | null;
    diaInteiro: boolean;
    titulo: string;
    /** Referência do Orca (`calendar:...:event:...`), usada para buscar a descrição. */
    ref: string | null;
    checklist: ItemChecklist[];
    links: string[];
};

export type RoadmapAberto = {
    slug: string;
    nome: string;
    arquivo: string;
    feitas: number;
    total: number;
    faltam: string[];
    proximaReuniao: string | null;
};

export type PendenciaFoco = { texto: string; prazo: string; hora: string | null; categoria: string };

export type Foco = {
    atualizadoEm: string;
    erro: string | null;
    hoje: { data: string; eventos: EventoFoco[] };
    semana: { meta: EventoFoco | null; dias: { data: string; eventos: EventoFoco[] }[] };
    aberto: { roadmaps: RoadmapAberto[]; pendencias: PendenciaFoco[] };
};

/**
 * A descrição do Google Calendar às vezes vem em HTML. Converte para texto: `<br>` e
 * fechamento de bloco viram quebra de linha, `<a href="u">` vira a própria URL e as
 * outras tags somem. Assim o mesmo parser serve para texto e HTML.
 */
function htmlParaTexto(descricao: string): string {
    return descricao
        .replace(/<br\s*\/?>/gi, "\n")
        .replace(/<\/(p|div|li)>/gi, "\n")
        .replace(/<a\s[^>]*href="([^"]+)"[^>]*>.*?<\/a>/gi, " $1 ")
        .replace(/<[^>]+>/g, "")
        .replace(/&amp;/g, "&")
        .replace(/&nbsp;/g, " ");
}

// Marcadores de checklist que o Heitor (e o Claude) usam nas descrições.
const ITEM_RE = /^(?:(☐)|(☑|✅|✔)|-\s*\[( |x|X)\])\s*(.+)$/u;
const URL_RE = /https?:\/\/[^\s<>"]+/g;

/** Tira do evento só o que é acionável: os itens de checklist e os links. */
export function extrairChecklist(descricao: string): { checklist: ItemChecklist[]; links: string[] } {
    const texto = htmlParaTexto(descricao);
    const checklist: ItemChecklist[] = [];
    for (const linha of texto.split(/\r?\n/)) {
        const m = ITEM_RE.exec(linha.trim());
        if (m === null) continue;
        const feito = m[2] !== undefined || (m[3] !== undefined && m[3].toLowerCase() === "x");
        checklist.push({ texto: (m[4] ?? "").trim(), feito });
    }

    const links: string[] = [];
    for (const bruto of texto.match(URL_RE) ?? []) {
        // Pontuação colada no fim ("...a." ou "(...b)") não faz parte do link.
        const url = bruto.replace(/[.,;:!?)\]]+$/, "");
        if (!links.includes(url)) links.push(url);
    }
    return { checklist, links };
}

export function ehMeta(titulo: string): boolean {
    return titulo.trim().startsWith("📌 Meta");
}

/**
 * A Meta é um evento de dia inteiro só no primeiro dia da semana. Por isso a "Meta da
 * semana" é a mais recente até hoje; se ainda não houver, a próxima.
 */
export function escolherMeta(eventos: EventoFoco[], hoje: string): EventoFoco | null {
    const metas = eventos.filter((e) => ehMeta(e.titulo)).sort((a, b) => a.data.localeCompare(b.data));
    const passadas = metas.filter((e) => e.data <= hoje);
    return passadas.at(-1) ?? metas.find((e) => e.data > hoje) ?? null;
}

/** Conta as tarefas `- [x]` / `- [ ]` de um roadmap e lista as que faltam. */
export function lerRoadmapAberto(markdown: string): { feitas: number; total: number; faltam: string[] } {
    let feitas = 0;
    let total = 0;
    const faltam: string[] = [];
    for (const linha of markdown.split(/\r?\n/)) {
        const m = /^\s*-\s*\[( |x|X)\]\s*(.+)$/.exec(linha);
        if (m === null) continue;
        total++;
        if (m[1] === " ") faltam.push((m[2] ?? "").trim());
        else feitas++;
    }
    return { feitas, total, faltam };
}
