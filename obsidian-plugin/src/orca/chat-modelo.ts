// Montagem pura de textos e argumentos do card do Coordenador. Sem "obsidian".

export type Projeto = {
    slug: string;
    nome: string;
    status: string;
    repo: string;
};

/** Interpreta `brain projetos --json` (contrato do motor); descarta projeto sem slug ou repo. */
export function interpretarProjetos(json: unknown): Projeto[] {
    const lista = (json as { projetos?: unknown } | null)?.projetos;
    if (!Array.isArray(lista)) return [];
    const saida: Projeto[] = [];
    for (const item of lista) {
        if (typeof item !== "object" || item === null) continue;
        const p = item as Record<string, unknown>;
        if (typeof p.slug !== "string" || p.slug === "" || typeof p.repo !== "string" || p.repo === "") continue;
        saida.push({
            slug: p.slug,
            nome: typeof p.nome === "string" && p.nome !== "" ? p.nome : p.slug,
            status: typeof p.status === "string" ? p.status : "",
            repo: p.repo,
        });
    }
    return saida;
}

/** Título do terminal; o card acha o Coordenador do projeto por ele (D4). */
export function tituloCoordenador(slug: string): string {
    return `Coordenador · ${slug}`;
}

/**
 * Prompt inicial do Coordenador (D4). `primeiroObjetivo` vai junto porque o Claude ainda está
 * subindo quando o `agent launch` volta: mandar um segundo texto logo depois seria uma aposta.
 */
export function promptInicial(nomeProjeto: string, primeiroObjetivo?: string): string {
    const base = [
        `Você é o Coordenador do projeto "${nomeProjeto}".`,
        "Cada mensagem do Heitor é um objetivo.",
        "Use a skill /orquestrar: planeje, espere o ok dele, suba os workers, acompanhe e entregue.",
        "Responda curto.",
        "Nunca faça commit nem push sem ele pedir.",
    ].join(" ");
    const objetivo = primeiroObjetivo?.trim();
    return objetivo ? `${base}\n\nPrimeiro objetivo: ${objetivo}` : base;
}

/** O repo do projeto precisa estar no `orca repo list` (comparação por caminho, sem barra final). */
export function repoCadastrado(json: unknown, repoPath: string): boolean {
    const repos = (json as { result?: { repos?: unknown } } | null)?.result?.repos;
    if (!Array.isArray(repos)) return false;
    const limpa = (s: string): string => s.replace(/\/+$/, "");
    return repos.some((r) => typeof (r as { path?: unknown })?.path === "string" && limpa((r as { path: string }).path) === limpa(repoPath));
}

// Todos os comandos usam `--environment local` e o valor colado ao flag (`--flag=valor`):
// assim um texto do usuário que comece com "-" nunca é lido como outro flag.
const LOCAL = ["--environment", "local"];

export const comandos = {
    listar: (): string[] => ["terminal", "list", "--json", ...LOCAL],
    lerTela: (handle: string, limite = 120): string[] => ["terminal", "read", `--terminal=${handle}`, "--screen", `--limit=${limite}`, "--json", ...LOCAL],
    enviar: (handle: string, texto: string): string[] => ["terminal", "send", `--terminal=${handle}`, `--text=${texto}`, "--enter", "--json", ...LOCAL],
    renomear: (handle: string, titulo: string): string[] => ["terminal", "rename", `--terminal=${handle}`, `--title=${titulo}`, "--json", ...LOCAL],
    focar: (handle: string): string[] => ["terminal", "switch", `--terminal=${handle}`, "--json", ...LOCAL],
    repos: (): string[] => ["repo", "list", "--json", ...LOCAL],
    lancar: (repoPath: string, prompt: string): string[] => [
        "agent", "launch", "--agent", "claude", `--worktree=path:${repoPath}`, "--surface", "terminal", `--prompt=${prompt}`, "--json", ...LOCAL,
    ],
};
