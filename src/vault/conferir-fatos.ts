// Fatos do git e do disco para o `brain conferir`. Aqui só se lê: nenhum subcomando que grave,
// nenhum fetch, e nada do repositório conferido é executado de propósito.

import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";

import { expandHome } from "./paths.js";

const GIT_TIMEOUT_MS = 2_000;
const MAX_SAIDA = 64 * 1024 * 1024;

/** O git não respondeu a tempo. Diferente de "não": quem recebe não pode concluir nada. */
export class PrazoEsgotado extends Error {}

export type ArquivoSujo = { caminho: string; novo: boolean };

/** Situação de um arquivo ou pasta: `limpo` = rastreado e igual ao último commit. */
export type SituacaoArquivo = "limpo" | "sujo" | "fora";

export type ArquivoAchado =
    | { tipo: "achado"; fatos: FatosRepo; caminho: string }
    | { tipo: "ausente" | "ambiguo" };

export type Worktree = { caminho: string; branch: string | null };

/** Sem as variáveis que apontam para outro repositório (existem quando um hook do git nos chama). */
function ambienteGit(): NodeJS.ProcessEnv {
    const env = { ...process.env };
    for (const nome of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_PREFIX"]) {
        delete env[nome];
    }
    // GIT_NO_LAZY_FETCH: num clone parcial, procurar um objeto que falta iria à rede.
    return { ...env, GIT_OPTIONAL_LOCKS: "0", GIT_NO_LAZY_FETCH: "1", GIT_TERMINAL_PROMPT: "0" };
}

/**
 * Roda um git de leitura em `dir`. `null` quando o git respondeu "não" (saída diferente de zero).
 * `--no-optional-locks` impede o `git status` de regravar o índice; `core.fsmonitor=false` impede
 * o repositório de escolher um programa para o git executar.
 */
export function gitLeitura(dir: string, args: string[], prazo = Number.POSITIVE_INFINITY): string | null {
    const resta = Math.min(GIT_TIMEOUT_MS, prazo - Date.now());
    if (resta <= 0) {
        throw new PrazoEsgotado("tempo esgotado antes de consultar o git");
    }
    const r = spawnSync(
        "git",
        ["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "core.quotePath=false", "-C", dir, ...args],
        {
            encoding: "utf-8",
            env: ambienteGit(),
            stdio: ["ignore", "pipe", "ignore"],
            timeout: Math.ceil(resta),
            killSignal: "SIGKILL",
            maxBuffer: MAX_SAIDA,
        },
    );
    if (r.error !== undefined) {
        if ((r.error as NodeJS.ErrnoException).code === "ETIMEDOUT") {
            throw new PrazoEsgotado(`git ${args[0]} não respondeu a tempo`);
        }
        throw r.error;
    }
    return r.status === 0 ? r.stdout : null;
}

function memo<T>(calcular: () => T): () => T {
    let guardado: { valor: T } | null = null;
    return () => (guardado ??= { valor: calcular() }).valor;
}

function partesZ(saida: string | null): string[] {
    return (saida ?? "").split("\0").filter((parte) => parte.length > 0);
}

function semBarraFinal(caminho: string): string {
    return caminho.replace(/\/+$/, "");
}

/** Consultas a um repositório, cada uma feita no máximo uma vez. */
export class FatosRepo {
    readonly pasta: string;
    private readonly prazo: number;

    constructor(pasta: string, prazo = Number.POSITIVE_INFINITY) {
        this.pasta = pasta;
        this.prazo = prazo;
    }

    private git(...args: string[]): string | null {
        return gitLeitura(this.pasta, args, this.prazo);
    }

    readonly existe = memo(() => existsSync(this.pasta));
    readonly paiExiste = memo(() => existsSync(dirname(this.pasta)));

    private readonly topo = memo((): string | null => {
        const topo = this.existe() ? this.git("rev-parse", "--show-toplevel")?.replace(/\n$/, "") ?? "" : "";
        return topo.length > 0 ? topo : null;
    });

    /** Raiz da cópia de trabalho, ou `null` se a pasta não é um repositório git com commits. */
    readonly raiz = memo((): string | null =>
        this.topo() !== null && this.temCommit("HEAD") ? this.topo() : null);

    /** Repositório recém-criado: "nada commitado" é verdade. */
    readonly semHistorico = memo((): boolean => this.topo() !== null && this.raiz() === null);

    readonly sujos = memo((): ArquivoSujo[] => {
        const saida: ArquivoSujo[] = [];
        const partes = partesZ(this.git("status", "--porcelain=v1", "-z", "--untracked-files=normal"));
        for (let i = 0; i < partes.length; i++) {
            const parte = partes[i] ?? "";
            const sinais = parte.slice(0, 2);
            saida.push({ caminho: parte.slice(3), novo: sinais === "??" || sinais.startsWith("A") });
            if (/[RC]/.test(sinais)) {
                i++; // no formato -z, o nome antigo vem na parte seguinte
            }
        }
        return saida;
    });

    readonly rastreados = memo((): string[] => partesZ(this.git("ls-files", "-z", "--full-name", ":/")));

    readonly branchAtual = memo((): string | null => this.git("symbolic-ref", "--quiet", "--short", "HEAD")?.trim() ?? null);

    /** Branches locais e remotas conhecidas; as remotas sem o nome do remoto. */
    readonly branches = memo((): Set<string> => {
        const nomes = new Set<string>();
        const saida = this.git("for-each-ref", "--format=%(refname)", "refs/heads", "refs/remotes") ?? "";
        for (const ref of saida.split("\n")) {
            const nome = /^refs\/heads\/(.+)$/.exec(ref)?.[1] ?? /^refs\/remotes\/[^/]+\/(.+)$/.exec(ref)?.[1];
            if (nome !== undefined) {
                nomes.add(nome);
            }
        }
        return nomes;
    });

    readonly temBranchRemota = memo((): boolean =>
        (this.git("for-each-ref", "--count=1", "--format=%(refname)", "refs/remotes") ?? "").trim().length > 0);

    readonly temStash = memo((): boolean => this.git("rev-parse", "--verify", "--quiet", "refs/stash") !== null);

    readonly worktrees = memo((): Worktree[] => {
        const saida: Worktree[] = [];
        for (const bloco of (this.git("worktree", "list", "--porcelain") ?? "").split("\n\n")) {
            const caminho = /^worktree (.+)$/m.exec(bloco)?.[1];
            if (caminho !== undefined) {
                saida.push({ caminho, branch: /^branch refs\/heads\/(.+)$/m.exec(bloco)?.[1] ?? null });
            }
        }
        return saida;
    });

    /** Os outros worktrees do mesmo repositório que ainda estão no disco. */
    readonly outrosWorktrees = memo((): FatosRepo[] =>
        this.worktrees()
            .filter((w) => w.caminho !== this.raiz() && existsSync(w.caminho))
            .map((w) => new FatosRepo(w.caminho, this.prazo)));

    /**
     * Os que já existiam em `data`. O que está num worktree criado depois do estado não pode ser o
     * trabalho de que ele fala. O arquivo `.git` do worktree é escrito uma vez, na criação.
     */
    worktreesDesde(data: Date | null): FatosRepo[] {
        return this.outrosWorktrees().filter((w) => data === null || statSync(join(w.pasta, ".git")).mtimeMs <= data.getTime());
    }

    ultimoCommit(): Date | null {
        const saida = this.git("log", "-1", "--format=%cI")?.trim() ?? "";
        return saida.length > 0 ? new Date(saida) : null;
    }

    commitsDepois(data: Date, arquivo?: string): number {
        const alvo = arquivo === undefined ? [] : ["--", `:(top,literal)${arquivo}`];
        // `--since` inclui o próprio segundo; um commit feito junto com o estado não é "depois".
        const desde = new Date(data.getTime() + 1_000).toISOString();
        return Number(this.git("rev-list", "--count", `--since=${desde}`, "HEAD", ...alvo) ?? 0);
    }

    temCommit(hash: string): boolean {
        return this.git("rev-parse", "--verify", "--quiet", `${hash}^{commit}`) !== null;
    }

    /** O commit está em alguma branch remota conhecida? (até o último fetch ou push) */
    commitEnviado(hash: string): boolean {
        const saida = this.git("for-each-ref", "--count=1", "--format=%(refname)", `--contains=${hash}`, "refs/remotes");
        return (saida ?? "").trim().length > 0;
    }

    /** Quantos commits locais não estão em nenhuma branch remota conhecida. */
    commitsSemPush(branch?: string): number | null {
        const alvo = branch === undefined ? ["HEAD", "--branches"] : [`refs/heads/${branch}`];
        const saida = this.git("rev-list", "--count", ...alvo, "--not", "--remotes");
        return saida === null ? null : Number(saida);
    }

    temBranchLocal(branch: string): boolean {
        return this.git("rev-parse", "--verify", "--quiet", `refs/heads/${branch}`) !== null;
    }

    situacao(arquivo: string): SituacaoArquivo {
        const alvo = semBarraFinal(arquivo);
        const dentro = (caminho: string, pasta: string): boolean => caminho === pasta || caminho.startsWith(`${pasta}/`);
        const sujo = this.sujos().some(({ caminho }) => {
            const outro = semBarraFinal(caminho);
            return dentro(outro, alvo) || dentro(alvo, outro);
        });
        if (sujo) {
            return "sujo";
        }
        return this.rastreados().some((caminho) => dentro(caminho, alvo)) ? "limpo" : "fora";
    }

    /** Número de linhas do arquivo, ou `null` se não dá para ler como texto. */
    linhas(arquivo: string): number | null {
        try {
            const texto = readFileSync(join(this.raiz() ?? this.pasta, arquivo), "utf-8");
            return texto.includes("\0") ? null : texto.replace(/\n$/, "").split("\n").length;
        } catch {
            return null;
        }
    }

    /**
     * Acha o arquivo citado. Caminho absoluto ou com `~` vale no repositório que o contém. Nome
     * incompleto só vale se um único arquivo rastreado terminar assim.
     */
    acharArquivo(citado: string): ArquivoAchado {
        const raiz = this.raiz();
        if (raiz === null) {
            return { tipo: "ausente" };
        }
        if (citado.startsWith("~/") || isAbsolute(citado)) {
            return this.acharAbsoluto(expandHome(citado), raiz);
        }
        const limpo = semBarraFinal(citado.replace(/^\.\//, ""));
        if (limpo.length === 0 || limpo.split("/").includes("..")) {
            return { tipo: "ausente" };
        }
        if (existsSync(join(raiz, limpo)) || this.situacao(limpo) !== "fora") {
            return { tipo: "achado", fatos: this, caminho: limpo };
        }
        const finais = this.rastreados().filter((caminho) => caminho.endsWith(`/${limpo}`));
        const [unico] = finais;
        if (finais.length === 1 && unico !== undefined) {
            return { tipo: "achado", fatos: this, caminho: unico };
        }
        return { tipo: finais.length > 1 ? "ambiguo" : "ausente" };
    }

    private acharAbsoluto(caminho: string, raiz: string): ArquivoAchado {
        if (!existsSync(caminho)) {
            return { tipo: "ausente" };
        }
        const real = realpathSync(caminho);
        const pasta = statSync(real).isDirectory() ? real : dirname(real);
        const dono = new FatosRepo(pasta, this.prazo).raiz();
        if (dono === null) {
            return { tipo: "ausente" };
        }
        const fatos = dono === raiz ? this : new FatosRepo(dono, this.prazo);
        return { tipo: "achado", fatos, caminho: relative(dono, real) };
    }

    /** Existe worktree com este nome, caminho ou branch, na lista do git ou na pasta do Orca? */
    temWorktree(citado: string): boolean {
        const alvo = semBarraFinal(citado);
        if (alvo.startsWith("~/") || isAbsolute(alvo)) {
            const caminho = expandHome(alvo);
            return existsSync(caminho) || this.worktrees().some((w) => w.caminho === caminho);
        }
        const nome = basename(alvo);
        const naLista = this.worktrees().some((w) =>
            basename(w.caminho) === nome || w.branch === alvo || basename(w.branch ?? "") === nome);
        return naLista || existsSync(join(this.pasta, alvo)) || pastasDoOrca().some((pasta) =>
            existsSync(join(pasta, nome)) || existsSync(join(pasta, alvo)));
    }

    /** Contagem no texto dos arquivos de teste; não roda nada, por isso é só aproximada. */
    readonly testesNoTexto = memo((): number => {
        let total = 0;
        for (const caminho of this.rastreados()) {
            if (!/(?:\.(?:test|spec)\.[cm]?[jt]sx?|(?:^|\/)test_[^/]*\.py|_test\.(?:py|go))$/.test(caminho)) {
                continue;
            }
            try {
                const texto = readFileSync(join(this.raiz() ?? this.pasta, caminho), "utf-8");
                total += texto.match(/^\s*(?:(?:it|test)(?:\.\w+)?\s*\(|(?:async )?def test_|func Test)/gm)?.length ?? 0;
            } catch {
                // arquivo apagado da cópia de trabalho
            }
        }
        return total;
    });
}

function pastasDoOrca(): string[] {
    const base = join(homedir(), "orca", "workspaces");
    try {
        return readdirSync(base, { withFileTypes: true })
            .filter((entrada) => entrada.isDirectory())
            .map((entrada) => `${base}${sep}${entrada.name}`);
    } catch {
        return [];
    }
}
