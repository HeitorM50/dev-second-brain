import { Modal, Notice } from "obsidian";
import { resolve } from "node:path";
import type BrainPainel from "../main";
import type { ResultadoCli } from "../cli";
import {
    alternarChave,
    chaveItem,
    chaveRepo,
    separarOcultos,
    interpretarDetalheIssue,
    interpretarListaGh,
    contarAbas,
    montarPromptShip,
    ordenarPorAtualizacao,
    type ItemFila,
    type Ocultos,
} from "./fila-modelo";

type Projeto = {
    repo?: string;
    nome: string;
};

type RepositorioOrca = {
    id: string;
    caminho: string;
    kind: string;
    identidades: string[];
};

type DadosFila = {
    issues: ItemFila[];
    prs: ItemFila[];
    paraMim: ItemFila[];
    idsDosRepos: Record<string, string>;
    totalProjetos: number;
    projetosIndisponiveis: number;
    avisos: string[];
    login: string;
};

type AbaFila = "issues" | "prs" | "paraMim";
type EstadoBlocoFila = {
    abaAtual: AbaFila;
    atualizando: boolean;
    /** Mostra, no fim da lista, os itens ocultos com o botão Restaurar. */
    verOcultos: boolean;
};

function ocultosAtuais(plugin: BrainPainel): Ocultos {
    return { itens: plugin.config.filaOcultos ?? [], repos: plugin.config.filaReposOcultos ?? [] };
}

/** Grava a mudança na configuração do plugin (data.json) e redesenha a fila. Nada vai para o GitHub. */
async function mudarOcultos(
    plugin: BrainPainel,
    mudanca: { item?: string; repo?: string; ocultar: boolean },
    redesenhar: () => void,
): Promise<void> {
    if (mudanca.item) plugin.config.filaOcultos = alternarChave(plugin.config.filaOcultos ?? [], mudanca.item, mudanca.ocultar);
    if (mudanca.repo) plugin.config.filaReposOcultos = alternarChave(plugin.config.filaReposOcultos ?? [], mudanca.repo, mudanca.ocultar);
    await plugin.salvarConfig();
    redesenhar();
}

const DURACAO_CACHE_MS = 10 * 60 * 1000;
let cache: { salvoEm: number; dados: DadosFila } | undefined;
let carregamento: Promise<DadosFila> | undefined;
const shipsEmAndamento = new Set<string>();
const botoesShipEmAndamento = new Map<string, Set<HTMLButtonElement>>();

type AlvoProjeto = {
    nomeRepositorio: string;
    idRepositorio?: string;
};

type ResultadoConsultaRepositorio = {
    issues: ItemFila[];
    prs: ItemFila[];
    avisos: string[];
};

function registro(valor: unknown): Record<string, unknown> | undefined {
    return typeof valor === "object" && valor !== null && !Array.isArray(valor)
        ? (valor as Record<string, unknown>)
        : undefined;
}

function mensagemErro(erro: unknown): string {
    return erro instanceof Error ? erro.message : String(erro);
}

function verificarResultado(resultado: ResultadoCli, comando: string): string {
    if (resultado.codigo !== 0) {
        throw new Error(`${comando} falhou: ${resultado.stderr.trim() || resultado.stdout.trim() || `código ${resultado.codigo}`}`);
    }
    return resultado.stdout;
}

function chaveRepositorio(nome: string): string {
    return nome
        .trim()
        .replace(/^https:\/\/github\.com\//i, "")
        .replace(/^github\.com\//i, "")
        .replace(/\.git$/i, "")
        .replace(/\/$/, "")
        .toLowerCase();
}

function obterProjetos(valor: unknown): Projeto[] {
    const projetos = registro(valor)?.projetos;
    if (!Array.isArray(projetos)) throw new Error("brain projetos --json não devolveu a lista esperada.");
    return projetos.map((item, indice) => {
        const projeto = registro(item);
        return {
            repo: typeof projeto?.repo === "string" && projeto.repo.trim() ? projeto.repo : undefined,
            nome: typeof projeto?.nome === "string" && projeto.nome.trim() ? projeto.nome : `Projeto ${indice + 1}`,
        };
    });
}

function obterRepositoriosOrca(stdout: string): RepositorioOrca[] {
    let dados: unknown;
    try {
        dados = JSON.parse(stdout);
    } catch {
        throw new Error("orca repo list não devolveu JSON válido.");
    }
    const raiz = registro(dados);
    const repos = registro(raiz?.result)?.repos ?? raiz?.repos;
    if (!Array.isArray(repos)) throw new Error("orca repo list não devolveu a lista esperada.");

    return repos.flatMap((valor): RepositorioOrca[] => {
        const repo = registro(valor);
        if (typeof repo?.id !== "string" || typeof repo.path !== "string") return [];
        const gitRemote = registro(repo.gitRemoteIdentity);
        const repoIcon = registro(repo.repoIcon);
        const upstream = registro(repo.upstream);
        const identidades = [
            gitRemote?.canonicalKey,
            repoIcon?.label,
            typeof upstream?.owner === "string" && typeof upstream.repo === "string"
                ? `${upstream.owner}/${upstream.repo}`
                : undefined,
        ].filter((valor): valor is string => typeof valor === "string");

        return [
            {
                id: repo.id,
                caminho: repo.path,
                kind: typeof repo.kind === "string" ? repo.kind : "",
                identidades,
            },
        ];
    });
}

async function resolverProjeto(
    plugin: BrainPainel,
    projeto: Projeto,
    idsPorCaminho: Map<string, string>,
): Promise<AlvoProjeto | undefined> {
    if (!projeto.repo) return undefined;
    try {
        const resultado = await plugin.gh(["repo", "view", "--json", "nameWithOwner"], { cwd: projeto.repo });
        const stdout = verificarResultado(resultado, `gh repo view (${projeto.nome})`);
        const dados = registro(JSON.parse(stdout));
        if (typeof dados?.nameWithOwner !== "string" || !dados.nameWithOwner.trim()) {
            throw new Error("nameWithOwner ausente.");
        }
        const idRepositorio = idsPorCaminho.get(resolve(projeto.repo));
        return {
            nomeRepositorio: dados.nameWithOwner,
            ...(idRepositorio ? { idRepositorio } : {}),
        };
    } catch {
        return undefined;
    }
}

async function consultarRepositorio(
    plugin: BrainPainel,
    alvo: AlvoProjeto,
): Promise<ResultadoConsultaRepositorio> {
    const avisos: string[] = [];
    const [resultadoIssues, resultadoPrs] = await Promise.allSettled([
        plugin.gh([
            "issue", "list", "-R", alvo.nomeRepositorio, "--state", "open", "--limit", "50",
            "--json", "number,title,url,labels,assignees,updatedAt",
        ]),
        plugin.gh([
            "pr", "list", "-R", alvo.nomeRepositorio, "--state", "open",
            "--json", "number,title,url,isDraft,author,updatedAt",
        ]),
    ]);

    let issues: ItemFila[] = [];
    if (resultadoIssues.status === "fulfilled") {
        try {
            issues = interpretarListaGh(
                verificarResultado(resultadoIssues.value, `gh issue list (${alvo.nomeRepositorio})`),
                "issue",
                alvo.nomeRepositorio,
            );
        } catch (erro) {
            avisos.push(mensagemErro(erro));
        }
    } else {
        avisos.push(mensagemErro(resultadoIssues.reason));
    }

    let prs: ItemFila[] = [];
    if (resultadoPrs.status === "fulfilled") {
        try {
            prs = interpretarListaGh(
                verificarResultado(resultadoPrs.value, `gh pr list (${alvo.nomeRepositorio})`),
                "pr",
                alvo.nomeRepositorio,
            );
        } catch (erro) {
            avisos.push(mensagemErro(erro));
        }
    } else {
        avisos.push(mensagemErro(resultadoPrs.reason));
    }

    return { issues, prs, avisos };
}

async function consultarParaMim(plugin: BrainPainel): Promise<{ itens: ItemFila[]; avisos: string[] }> {
    const [resultadoIssues, resultadoPrs] = await Promise.allSettled([
        plugin.gh([
            "search", "issues", "--assignee", "@me", "--state", "open", "--limit", "100",
            "--sort", "updated", "--order", "desc", "--json", "number,title,url,repository,assignees,updatedAt",
        ]),
        plugin.gh([
            "search", "prs", "--review-requested", "@me", "--state", "open", "--limit", "100",
            "--sort", "updated", "--order", "desc", "--json", "number,title,url,repository,isDraft,updatedAt",
        ]),
    ]);

    const avisos: string[] = [];
    const itens: ItemFila[] = [];
    if (resultadoIssues.status === "fulfilled") {
        try {
            itens.push(...interpretarListaGh(verificarResultado(resultadoIssues.value, "gh search issues"), "issue"));
        } catch (erro) {
            avisos.push(mensagemErro(erro));
        }
    } else {
        avisos.push(mensagemErro(resultadoIssues.reason));
    }

    if (resultadoPrs.status === "fulfilled") {
        try {
            itens.push(...interpretarListaGh(verificarResultado(resultadoPrs.value, "gh search prs"), "pr"));
        } catch (erro) {
            avisos.push(mensagemErro(erro));
        }
    } else {
        avisos.push(mensagemErro(resultadoPrs.reason));
    }
    return { itens: ordenarPorAtualizacao(itens), avisos };
}

async function buscarDados(plugin: BrainPainel): Promise<DadosFila> {
    const projetos = obterProjetos(await plugin.brainJson<unknown>(["projetos", "--json"]));
    const avisos: string[] = [];
    const [resultadoOrca, resultadoLogin] = await Promise.allSettled([
        plugin.orca(["repo", "list", "--json"]),
        plugin.gh(["api", "user", "--jq", ".login"]),
    ]);

    let repositoriosOrca: RepositorioOrca[] = [];
    if (resultadoOrca.status === "fulfilled") {
        try {
            repositoriosOrca = obterRepositoriosOrca(verificarResultado(resultadoOrca.value, "orca repo list"));
        } catch (erro) {
            avisos.push(`Ship indisponível: ${mensagemErro(erro)}`);
        }
    } else {
        avisos.push(`Ship indisponível: ${mensagemErro(resultadoOrca.reason)}`);
    }

    const login = resultadoLogin.status === "fulfilled"
        ? resultadoLogin.value.codigo === 0
            ? resultadoLogin.value.stdout.trim()
            : ""
        : "";
    if (!login) {
        const erro = resultadoLogin.status === "rejected"
            ? mensagemErro(resultadoLogin.reason)
            : resultadoLogin.value.stderr.trim() || "login não encontrado.";
        avisos.push(`Não foi possível identificar a conta do GitHub: ${erro}`);
    }

    const idsPorCaminho = new Map<string, string>();
    const idsDosRepos: Record<string, string> = {};
    for (const repo of repositoriosOrca) {
        if (repo.kind !== "folder") idsPorCaminho.set(resolve(repo.caminho), repo.id);
        for (const identidade of repo.identidades) {
            if (repo.kind !== "folder") idsDosRepos[chaveRepositorio(identidade)] ??= repo.id;
        }
    }

    const alvosProjetos = await Promise.all(
        projetos.map((projeto) => resolverProjeto(plugin, projeto, idsPorCaminho)),
    );
    let projetosIndisponiveis = 0;
    const reposUnicos = new Map<string, AlvoProjeto>();
    for (const alvo of alvosProjetos) {
        if (!alvo) {
            projetosIndisponiveis++;
            continue;
        }
        const chave = chaveRepositorio(alvo.nomeRepositorio);
        const existente = reposUnicos.get(chave);
        if (!existente) reposUnicos.set(chave, alvo);
        else if (!existente.idRepositorio && alvo.idRepositorio) existente.idRepositorio = alvo.idRepositorio;
    }

    const [resultadosRepos, resultadoParaMim] = await Promise.all([
        Promise.all(
            [...reposUnicos.entries()].map(async ([chave, alvo]) => ({
                chave,
                alvo,
                resultado: await consultarRepositorio(plugin, alvo),
            })),
        ),
        consultarParaMim(plugin),
    ]);

    const issues: ItemFila[] = [];
    const prs: ItemFila[] = [];
    for (const { chave, alvo, resultado } of resultadosRepos) {
        issues.push(...resultado.issues);
        prs.push(...resultado.prs);
        if (alvo.idRepositorio) {
            idsDosRepos[chave] = alvo.idRepositorio;
        }
        avisos.push(...resultado.avisos);
    }

    avisos.push(...resultadoParaMim.avisos);
    if (avisos.length > 0) avisos.unshift(`${avisos.length} consulta(s) tiveram problemas; os resultados disponíveis continuam exibidos.`);

    return {
        issues: ordenarPorAtualizacao(issues),
        prs: ordenarPorAtualizacao(prs),
        paraMim: resultadoParaMim.itens,
        idsDosRepos,
        totalProjetos: projetos.length,
        projetosIndisponiveis,
        avisos,
        login,
    };
}

async function obterDados(plugin: BrainPainel, forcar = false): Promise<DadosFila> {
    if (!forcar && cache && Date.now() - cache.salvoEm < DURACAO_CACHE_MS) return cache.dados;
    if (carregamento) return carregamento;

    carregamento = buscarDados(plugin)
        .then((dados) => {
            cache = { salvoEm: Date.now(), dados };
            return dados;
        })
        .finally(() => {
            carregamento = undefined;
        });
    return carregamento;
}

function nomeAba(aba: AbaFila, dados: DadosFila, ocultos: Ocultos): string {
    const visiveis = (itens: ItemFila[]) => separarOcultos(itens, ocultos).visiveis;
    const contagens = contarAbas(visiveis(dados.issues), visiveis(dados.prs), visiveis(dados.paraMim));
    if (aba === "issues") return `Issues · ${contagens.issues}`;
    if (aba === "prs") return `PRs · ${contagens.prs}`;
    return `Para mim · ${contagens.paraMim}`;
}

function criarLinha(
    plugin: BrainPainel,
    lista: HTMLElement,
    item: ItemFila,
    dados: DadosFila,
    aba: AbaFila,
    redesenhar: () => void,
    oculto = false,
): void {
    const linha = lista.createDiv({ cls: "brain-fila-item" });
    if (oculto) linha.addClass("is-oculto");
    linha.createDiv({ cls: "brain-fila-item__repo", text: `${item.repositorio} · #${item.numero}` });
    const detalhe = linha.createDiv({ cls: "brain-fila-item__detalhe" });
    if (item.url) {
        const titulo = detalhe.createEl("a", { text: item.titulo });
        titulo.href = item.url;
        titulo.target = "_blank";
        titulo.rel = "noopener noreferrer";
    } else {
        detalhe.createSpan({ text: item.titulo });
    }

    const atribuida = (dados.login && item.atribuicoes.some((login) => login.toLowerCase() === dados.login.toLowerCase()))
        || (aba === "paraMim" && item.tipo === "issue");
    if (atribuida) detalhe.createSpan({ cls: "brain-fila-badge", text: "Atribuído a mim" });
    if (item.rascunho) detalhe.createSpan({ cls: "brain-fila-badge", text: "Rascunho" });

    if (item.tipo === "issue") {
        const botaoShip = detalhe.createEl("button", { cls: "brain-fila-ship", text: "Ship" });
        const repoId = dados.idsDosRepos[chaveRepositorio(item.repositorio)];
        const chaveShip = `${item.repositorio}#${item.numero}`;
        botaoShip.dataset.shipKey = chaveShip;
        if (!repoId) {
            botaoShip.disabled = true;
            botaoShip.title = "Ship disponível apenas para repositórios registrados no Orca.";
        } else {
            botaoShip.addEventListener("click", () => confirmarShip(plugin, item, repoId, botaoShip));
            if (shipsEmAndamento.has(chaveShip)) registrarBotaoShip(chaveShip, botaoShip);
        }
    }

    // Ocultar é só no painel: some daqui, mas a issue/PR continua igual no GitHub.
    const acoes = detalhe.createDiv({ cls: "brain-fila-acoes" });
    if (oculto) {
        const repoInteiro = ocultosAtuais(plugin).repos.some((r) => chaveRepo(r) === chaveRepo(item.repositorio));
        acoes.createEl("button", { cls: "brain-fila-restaurar", text: repoInteiro ? "Restaurar repo" : "Restaurar" })
            .addEventListener("click", () => void mudarOcultos(
                plugin,
                repoInteiro ? { repo: item.repositorio, ocultar: false } : { item: chaveItem(item), ocultar: false },
                redesenhar,
            ));
        return;
    }
    const ocultar = acoes.createEl("button", { cls: "brain-fila-ocultar", text: "Ocultar" });
    ocultar.title = "Esconde só este item do painel (não mexe no GitHub).";
    ocultar.addEventListener("click", () => void mudarOcultos(plugin, { item: chaveItem(item), ocultar: true }, redesenhar));
    const ocultarRepo = acoes.createEl("button", { cls: "brain-fila-ocultar", text: "Ocultar repo" });
    ocultarRepo.title = `Esconde tudo de ${item.repositorio} (projeto morto, repo que não é seu).`;
    ocultarRepo.addEventListener("click", () => {
        void mudarOcultos(plugin, { repo: item.repositorio, ocultar: true }, redesenhar);
        new Notice(`${item.repositorio} oculto da fila. Para desfazer: "ocultos · mostrar", no fim da lista.`);
    });
}

function desenharFila(
    plugin: BrainPainel,
    raiz: HTMLElement,
    dados: DadosFila,
    estado: EstadoBlocoFila,
    erroAtualizacao = "",
): void {
    raiz.empty();
    const cabecalho = raiz.createDiv({ cls: "brain-fila-cabecalho" });
    const abas = cabecalho.createDiv({ cls: "brain-fila-abas" });
    const botoes: Array<{ aba: AbaFila; texto: string }> = [
        { aba: "issues", texto: nomeAba("issues", dados, ocultosAtuais(plugin)) },
        { aba: "prs", texto: nomeAba("prs", dados, ocultosAtuais(plugin)) },
        { aba: "paraMim", texto: nomeAba("paraMim", dados, ocultosAtuais(plugin)) },
    ];
    for (const { aba, texto } of botoes) {
        const botao = abas.createEl("button", { cls: "brain-fila-aba", text: texto });
        if (aba === estado.abaAtual) botao.addClass("is-active");
        botao.addEventListener("click", () => {
            estado.abaAtual = aba;
            desenharFila(plugin, raiz, dados, estado);
        });
    }

    const atualizar = cabecalho.createEl("button", {
        cls: "brain-fila-atualizar",
        text: estado.atualizando ? "Atualizando…" : "Atualizar",
    });
    atualizar.disabled = estado.atualizando;
    if (!estado.atualizando) {
        atualizar.addEventListener("click", () => {
            estado.atualizando = true;
            desenharFila(plugin, raiz, dados, estado);
            void obterDados(plugin, true)
                .then((novosDados) => {
                    if (!raiz.isConnected) return;
                    estado.atualizando = false;
                    desenharFila(plugin, raiz, novosDados, estado);
                })
                .catch((erro: unknown) => {
                    if (!raiz.isConnected) return;
                    estado.atualizando = false;
                    desenharFila(plugin, raiz, dados, estado, mensagemErro(erro));
                });
        });
    }

    if (dados.projetosIndisponiveis > 0) {
        raiz.createEl("p", {
            cls: "brain-fila-aviso",
            text: `Consulta indisponível em ${dados.projetosIndisponiveis}/${dados.totalProjetos} projetos.`,
        });
    }
    for (const aviso of dados.avisos) raiz.createEl("p", { cls: "brain-fila-aviso", text: aviso });
    if (erroAtualizacao) {
        raiz.createEl("p", { cls: "brain-fila-erro", text: `Não foi possível atualizar: ${erroAtualizacao}` });
    }

    const itens = estado.abaAtual === "issues"
        ? dados.issues
        : estado.abaAtual === "prs"
            ? dados.prs
            : dados.paraMim;
    const redesenhar = () => desenharFila(plugin, raiz, dados, estado);
    const { visiveis, escondidos } = separarOcultos(itens, ocultosAtuais(plugin));
    const lista = raiz.createDiv({ cls: "brain-fila-lista" });
    if (visiveis.length === 0) lista.createEl("p", { cls: "brain-fila-vazia", text: "Nenhum item aberto." });
    for (const item of visiveis) criarLinha(plugin, lista, item, dados, estado.abaAtual, redesenhar);

    if (escondidos.length > 0) {
        const alternar = raiz.createEl("button", {
            cls: "brain-fila-ver-ocultos",
            text: estado.verOcultos ? `${escondidos.length} ocultos · esconder` : `${escondidos.length} ocultos · mostrar`,
        });
        alternar.addEventListener("click", () => {
            estado.verOcultos = !estado.verOcultos;
            redesenhar();
        });
        if (estado.verOcultos) {
            const listaOcultos = raiz.createDiv({ cls: "brain-fila-lista brain-fila-lista--ocultos" });
            for (const item of escondidos) criarLinha(plugin, listaOcultos, item, dados, estado.abaAtual, redesenhar, true);
        }
    }
}

function registrarBotaoShip(chave: string, botao: HTMLButtonElement): void {
    let botoes = botoesShipEmAndamento.get(chave);
    if (!botoes) {
        botoes = new Set<HTMLButtonElement>();
        botoesShipEmAndamento.set(chave, botoes);
    }
    botoes.add(botao);
    botao.disabled = true;
}

function confirmarShip(plugin: BrainPainel, item: ItemFila, repoId: string, botao: HTMLButtonElement): void {
    const modal = new Modal(plugin.app);
    modal.titleEl.setText("Confirmar Ship");
    modal.contentEl.createEl("p", {
        text: `Cria o worktree issue-${item.numero} em ${item.repositorio} e abre um Claude com esta issue. Nada é commitado nem enviado.`,
    });
    const botoes = modal.contentEl.createDiv({ cls: "brain-fila-modal-botoes" });
    botoes.createEl("button", { text: "Cancelar" }).addEventListener("click", () => modal.close());
    const confirmar = botoes.createEl("button", { cls: "mod-cta", text: "Criar worktree" });
    confirmar.addEventListener("click", () => {
        modal.close();
        iniciarShip(plugin, item, repoId, botao);
    });
    modal.open();
}

function iniciarShip(plugin: BrainPainel, item: ItemFila, repoId: string, botao: HTMLButtonElement): void {
    const chave = `${item.repositorio}#${item.numero}`;
    if (shipsEmAndamento.has(chave)) return;

    shipsEmAndamento.add(chave);
    registrarBotaoShip(chave, botao);
    for (const outroBotao of document.querySelectorAll<HTMLButtonElement>(".brain-fila-ship")) {
        if (outroBotao.dataset.shipKey === chave && !outroBotao.disabled) registrarBotaoShip(chave, outroBotao);
    }
    new Notice(`Iniciando Ship para ${item.repositorio} #${item.numero}…`);
    void (async () => {
        try {
            await criarWorktreeShip(plugin, item, repoId);
            new Notice(`Worktree issue-${item.numero} criado; o Claude foi aberto.`);
        } catch (erro) {
            new Notice(`Ship falhou: ${mensagemErro(erro)}`);
        } finally {
            shipsEmAndamento.delete(chave);
            for (const botaoShip of botoesShipEmAndamento.get(chave) ?? []) {
                if (botaoShip.isConnected) botaoShip.disabled = false;
            }
            botoesShipEmAndamento.delete(chave);
        }
    })();
}

async function criarWorktreeShip(plugin: BrainPainel, item: ItemFila, repoId: string): Promise<void> {
    const detalhe = await plugin.gh([
        "issue", "view", String(item.numero), "-R", item.repositorio, "--json", "title,body,url",
    ]);
    const issue = interpretarDetalheIssue(verificarResultado(detalhe, `gh issue view #${item.numero}`));
    const prompt = montarPromptShip(item.repositorio, item.numero, issue.titulo, issue.corpo);
    const resultado = await plugin.orca([
        "worktree", "create",
        "--repo", `id:${repoId}`,
        "--name", `issue-${item.numero}`,
        "--no-parent",
        "--agent", "claude",
        "--issue", String(item.numero),
        "--prompt", prompt,
        "--json",
    ]);
    const stdout = verificarResultado(resultado, "orca worktree create");
    let resposta: unknown;
    try {
        resposta = JSON.parse(stdout);
    } catch {
        throw new Error("orca worktree create não devolveu JSON válido.");
    }
    if (registro(resposta)?.ok === false || registro(registro(resposta)?.result)?.ok === false) {
        throw new Error("O Orca não conseguiu criar o worktree.");
    }
}

export function registrarFila(plugin: BrainPainel): void {
    plugin.registerMarkdownCodeBlockProcessor("brain-fila", async (_source, el) => {
        const raiz = el.createDiv({ cls: "brain-fila" });
        const estado: EstadoBlocoFila = { abaAtual: "issues", atualizando: false, verOcultos: false };
        raiz.createEl("p", { cls: "brain-fila-carregando", text: "Carregando fila do GitHub…" });
        try {
            const dados = await obterDados(plugin);
            if (!raiz.isConnected) return;
            desenharFila(plugin, raiz, dados, estado);
        } catch (erro) {
            if (!raiz.isConnected) return;
            raiz.empty();
            raiz.createEl("p", { cls: "brain-fila-erro", text: `Não foi possível carregar a fila: ${mensagemErro(erro)}` });
        }
    });
}
