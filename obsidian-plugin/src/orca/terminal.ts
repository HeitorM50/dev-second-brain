// Lógica pura sobre terminais do Orca: limpar ANSI, ler o JSON do `orca terminal`
// e descobrir o que o Claude está fazendo pela tela. Sem "obsidian": testável no Node.

export type TerminalOrca = {
    handle: string;
    title: string;
    worktreePath: string;
    /** `exited`/`unknown` quando o Orca sabe; a lista só traz terminais vivos. */
    connected: boolean;
};

export type EstadoCoordenador = "parado" | "trabalhando" | "ocioso" | "esperando";

// Sequências de escape: CSI (cores, cursor, limpar linha), OSC (título da janela, links)
// e escapes curtos de duas teclas (ex.: ESC =, ESC 7). A ordem importa: OSC e CSI antes do curto.
// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b\[[0-?]*[ -/]*[@-~]|\u001b[@-Z\\-_=>78]/g;

/** Remove códigos ANSI e caracteres de controle soltos (menos \n e \t). */
export function tirarAnsi(texto: string): string {
    return (
        texto
            .replace(ANSI, "")
            .replace(/\r\n?/g, "\n")
            // eslint-disable-next-line no-control-regex
            .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
    );
}

/** Últimas `n` linhas (sem ANSI), sem linhas vazias sobrando no fim. */
export function ultimasLinhas(texto: string, n: number): string {
    const linhas = tirarAnsi(texto).split("\n").map((l) => l.replace(/\s+$/, ""));
    while (linhas.length > 0 && linhas[linhas.length - 1] === "") linhas.pop();
    return linhas.slice(-n).join("\n");
}

// Pedidos de permissão/confirmação do Claude. "Allow" sozinho casaria com qualquer
// resposta que use a palavra, então exijo a pergunta ("Allow ...?") ou o menu numerado.
const PEDIDO_PERMISSAO: RegExp[] = [
    /Do you want to/i,
    /^\s*(?:❯\s*)?1\.\s*Yes\b/m,
    /\(y\/n\)/i,
    /\[y\/N\]/i,
    /\bAllow\b[^\n]*\?/,
];

// Indicadores de que há um turno em andamento: o texto de interrupção do Claude
// e a linha do spinner ("✽ Sketching… (12s · esc to interrupt)"). O "✻ Crunched for 6m"
// do fim do turno não tem reticências, por isso não conta.
const TRABALHANDO: RegExp[] = [/esc to interrupt/i, /ctrl\+c to interrupt/i, /^\s*[✻✽✶✳✢·*]\s+\S+…/m];

/** Quantas linhas do fim da tela contam; texto antigo na tela não deve disparar alerta. */
const LINHAS_RECENTES = 25;

/**
 * Estado do Coordenador a partir da tela. `viva=false` (sem terminal) é `parado`.
 * "esperando" vence "trabalhando": o Claude pausa o turno para pedir permissão.
 */
export function detectarEstado(tela: string | null, viva: boolean): EstadoCoordenador {
    if (!viva || tela === null) return "parado";
    const recente = ultimasLinhas(tela, LINHAS_RECENTES);
    if (PEDIDO_PERMISSAO.some((r) => r.test(recente))) return "esperando";
    if (TRABALHANDO.some((r) => r.test(recente))) return "trabalhando";
    return "ocioso";
}

function objeto(v: unknown): Record<string, unknown> | null {
    return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

/** Interpreta `orca terminal list --json`. Ignora entradas sem handle. */
export function interpretarTerminais(json: unknown): TerminalOrca[] {
    const lista = objeto(objeto(json)?.result)?.terminals;
    if (!Array.isArray(lista)) return [];
    const saida: TerminalOrca[] = [];
    for (const item of lista) {
        const t = objeto(item);
        if (t === null || typeof t.handle !== "string") continue;
        saida.push({
            handle: t.handle,
            title: typeof t.title === "string" ? t.title : "",
            worktreePath: typeof t.worktreePath === "string" ? t.worktreePath : "",
            connected: t.connected !== false,
        });
    }
    return saida;
}

/** Interpreta `orca terminal read --json`: texto bruto da tela e se o terminal ainda roda. */
export function interpretarLeitura(json: unknown): { texto: string; rodando: boolean } | null {
    const t = objeto(objeto(objeto(json)?.result)?.terminal);
    if (t === null || !Array.isArray(t.tail)) return null;
    return {
        texto: t.tail.filter((l): l is string => typeof l === "string").join("\n"),
        rodando: t.status !== "exited",
    };
}

/** Procura recursivamente o primeiro handle `term_...` num JSON (resposta do `agent launch`). */
export function acharHandle(json: unknown): string | null {
    if (typeof json === "string") return /^term_[\w-]+$/.test(json) ? json : null;
    if (Array.isArray(json)) {
        for (const x of json) {
            const h = acharHandle(x);
            if (h !== null) return h;
        }
        return null;
    }
    const o = objeto(json);
    if (o === null) return null;
    for (const v of Object.values(o)) {
        const h = acharHandle(v);
        if (h !== null) return h;
    }
    return null;
}

/** O terminal do Coordenador do projeto, pelo nome `Coordenador · <slug>`. */
export function acharCoordenador(terminais: TerminalOrca[], titulo: string): TerminalOrca | null {
    return terminais.find((t) => t.connected && t.title.trim() === titulo) ?? null;
}
