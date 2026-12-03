import { ItemView, Notice, setIcon, TFile, type WorkspaceLeaf } from "obsidian";
import type BrainPainel from "../main";
import { hojeIso } from "./todo-modelo";
import {
    agruparEventosPorDia,
    caminhoNotaDiaria,
    descreverOrigem,
    deslocarMes,
    DIAS_SEMANA_CURTOS,
    formatarCabecalhoDia,
    formatarLinhaEvento,
    formatarTituloMes,
    gerarGradeMes,
    intervaloDoMes,
    type EventoAgenda,
    type RespostaAgenda,
} from "./agenda-modelo";

export const TIPO_VIEW_AGENDA = "brain-agenda";

function extrairMensagemErro(erro: unknown): string {
    return erro instanceof Error ? erro.message : String(erro);
}

export class ViewAgenda extends ItemView {
    private anoVisivel: number;
    private mesVisivel: number;
    private diaSelecionado: string;
    private resposta: RespostaAgenda | null = null;
    private eventosPorDia: Map<string, EventoAgenda[]> = new Map();
    private carregando = false;
    private erroCli: string | null = null;
    private requisicaoAtual = 0;

    constructor(leaf: WorkspaceLeaf, private readonly plugin: BrainPainel) {
        super(leaf);
        const agora = new Date();
        this.anoVisivel = agora.getFullYear();
        this.mesVisivel = agora.getMonth() + 1;
        this.diaSelecionado = hojeIso(agora);
    }

    getViewType(): string {
        return TIPO_VIEW_AGENDA;
    }

    getDisplayText(): string {
        return "Agenda";
    }

    getIcon(): string {
        return "calendar";
    }

    async onOpen(): Promise<void> {
        this.renderizar();
        await this.carregarMes();
    }

    async onClose(): Promise<void> {
        this.contentEl.empty();
    }

    private async carregarMes(): Promise<void> {
        const idReq = ++this.requisicaoAtual;
        this.carregando = true;
        this.erroCli = null;
        this.renderizar();

        const { de, ate } = intervaloDoMes(this.anoVisivel, this.mesVisivel);

        try {
            const dados = await this.plugin.brainJson<RespostaAgenda>([
                "agenda",
                "--json",
                "--de",
                de,
                "--ate",
                ate,
            ]);
            if (idReq !== this.requisicaoAtual) return;
            this.resposta = dados;
            this.eventosPorDia = agruparEventosPorDia(Array.isArray(dados.eventos) ? dados.eventos : []);
            this.erroCli = null;
        } catch (erro) {
            if (idReq !== this.requisicaoAtual) return;
            this.resposta = null;
            this.eventosPorDia = new Map();
            this.erroCli = `Não consegui carregar a agenda: ${extrairMensagemErro(erro)}`;
        } finally {
            if (idReq === this.requisicaoAtual) {
                this.carregando = false;
                this.renderizar();
            }
        }
    }

    private async navegarMes(delta: number): Promise<void> {
        const destino = deslocarMes(this.anoVisivel, this.mesVisivel, delta);
        this.anoVisivel = destino.ano;
        this.mesVisivel = destino.mes;
        // Ao trocar de mês, seleciona o dia de hoje se estiver no mês destino; senão, o dia 1.
        const hoje = hojeIso();
        const { de, ate } = intervaloDoMes(this.anoVisivel, this.mesVisivel);
        this.diaSelecionado = hoje >= de && hoje <= ate ? hoje : de;
        await this.carregarMes();
    }

    private async irParaHoje(): Promise<void> {
        const agora = new Date();
        const anoHoje = agora.getFullYear();
        const mesHoje = agora.getMonth() + 1;
        const mudouMes = anoHoje !== this.anoVisivel || mesHoje !== this.mesVisivel;

        this.anoVisivel = anoHoje;
        this.mesVisivel = mesHoje;
        this.diaSelecionado = hojeIso(agora);

        if (mudouMes || this.resposta === null) {
            await this.carregarMes();
        } else {
            this.renderizar();
        }
    }

    private async selecionarDia(dataIso: string, noMesAtual: boolean): Promise<void> {
        this.diaSelecionado = dataIso;
        if (!noMesAtual) {
            const partes = dataIso.split("-");
            const ano = Number(partes[0]);
            const mes = Number(partes[1]);
            if (Number.isFinite(ano) && Number.isFinite(mes)) {
                this.anoVisivel = ano;
                this.mesVisivel = mes;
                await this.carregarMes();
                return;
            }
        }
        this.renderizar();
    }

    private async abrirOuCriarNotaDeHoje(): Promise<void> {
        const hoje = hojeIso();
        const caminho = caminhoNotaDiaria(hoje);

        try {
            const existente = this.app.vault.getAbstractFileByPath(caminho);
            let arquivo: TFile;
            if (existente instanceof TFile) {
                arquivo = existente;
            } else {
                const pasta = this.app.vault.getAbstractFileByPath("diario");
                if (!pasta) {
                    await this.app.vault.createFolder("diario");
                }
                arquivo = await this.app.vault.create(caminho, `# ${hoje}\n\n`);
            }
            const folha = this.app.workspace.getLeaf(false);
            await folha.openFile(arquivo);
        } catch (erro) {
            new Notice(`Não consegui abrir a nota de hoje: ${extrairMensagemErro(erro)}`);
        }
    }

    private renderizar(): void {
        const raiz = this.contentEl;
        raiz.empty();
        raiz.addClass("brain-agenda-view");

        this.renderizarCabecalho(raiz);
        this.renderizarGrade(raiz);
        this.renderizarMensagens(raiz);
        this.renderizarEventosDoDia(raiz);
        this.renderizarRodape(raiz);
    }

    private renderizarCabecalho(raiz: HTMLElement): void {
        const cabecalho = raiz.createDiv({ cls: "brain-agenda-cabecalho" });

        const linhaTitulo = cabecalho.createDiv({ cls: "brain-agenda-titulo-linha" });
        const titulo = linhaTitulo.createSpan({ cls: "brain-agenda-titulo" });
        titulo.setText(formatarTituloMes(this.anoVisivel, this.mesVisivel));

        if (this.resposta) {
            const selo = descreverOrigem(this.resposta);
            if (selo) {
                const badge = linhaTitulo.createSpan({
                    cls: `brain-agenda-selo brain-agenda-selo--${selo.classe}`,
                    attr: { title: selo.detalhe },
                });
                badge.setText(selo.rotulo);
            }
        }

        const controles = cabecalho.createDiv({ cls: "brain-agenda-controles" });

        const btnAnterior = controles.createEl("button", {
            cls: "clickable-icon brain-agenda-nav",
            text: "‹",
            attr: { type: "button", "aria-label": "Mês anterior" },
        });
        btnAnterior.addEventListener("click", () => {
            void this.navegarMes(-1);
        });

        const btnHoje = controles.createEl("button", {
            cls: "brain-agenda-btn-hoje",
            text: "Hoje",
            attr: { type: "button" },
        });
        btnHoje.addEventListener("click", () => {
            void this.irParaHoje();
        });

        const btnProximo = controles.createEl("button", {
            cls: "clickable-icon brain-agenda-nav",
            text: "›",
            attr: { type: "button", "aria-label": "Próximo mês" },
        });
        btnProximo.addEventListener("click", () => {
            void this.navegarMes(1);
        });

        const btnAtualizar = controles.createEl("button", {
            cls: "clickable-icon brain-agenda-btn-atualizar",
            attr: { type: "button", "aria-label": "Atualizar agenda" },
        });
        btnAtualizar.disabled = this.carregando;
        btnAtualizar.toggleClass("brain-agenda-girando", this.carregando);
        setIcon(btnAtualizar, "refresh-cw");
        btnAtualizar.addEventListener("click", () => {
            void this.carregarMes();
        });
    }

    private renderizarGrade(raiz: HTMLElement): void {
        const grade = raiz.createDiv({ cls: "brain-agenda-grade" });

        for (const nomeDia of DIAS_SEMANA_CURTOS) {
            const cab = grade.createDiv({ cls: "brain-agenda-semana" });
            cab.setText(nomeDia);
        }

        const hoje = hojeIso();
        const diasComEvento = new Set(this.eventosPorDia.keys());
        const celulas = gerarGradeMes(this.anoVisivel, this.mesVisivel, hoje, diasComEvento);

        for (const celula of celulas) {
            const classes = ["brain-agenda-dia"];
            if (!celula.noMesAtual) classes.push("brain-agenda-dia--fora");
            if (celula.ehHoje) classes.push("brain-agenda-dia--hoje");
            if (celula.data === this.diaSelecionado) classes.push("brain-agenda-dia--selecionado");

            const btn = grade.createEl("button", {
                cls: classes.join(" "),
                attr: {
                    type: "button",
                    "aria-label": celula.data,
                    "aria-pressed": celula.data === this.diaSelecionado ? "true" : "false",
                },
            });

            const num = btn.createSpan({ cls: "brain-agenda-dia-numero" });
            num.setText(String(celula.dia));

            if (celula.temEvento) {
                btn.createSpan({ cls: "brain-agenda-ponto" });
            }

            btn.addEventListener("click", () => {
                void this.selecionarDia(celula.data, celula.noMesAtual);
            });
        }
    }

    private renderizarMensagens(raiz: HTMLElement): void {
        const mensagem =
            this.erroCli ??
            (this.resposta?.origem === "indisponivel" && this.resposta.erro
                ? `Agenda indisponível: ${this.resposta.erro}`
                : null);

        if (!mensagem) return;
        const aviso = raiz.createDiv({ cls: "brain-agenda-erro" });
        aviso.setText(mensagem);
    }

    private renderizarEventosDoDia(raiz: HTMLElement): void {
        const secao = raiz.createDiv({ cls: "brain-agenda-eventos" });
        const cabecalho = secao.createDiv({ cls: "brain-agenda-eventos-cabecalho" });
        cabecalho.setText(formatarCabecalhoDia(this.diaSelecionado));

        const eventos = this.eventosPorDia.get(this.diaSelecionado) ?? [];
        if (eventos.length === 0) {
            secao.createDiv({
                cls: "brain-agenda-vazio",
                text: this.carregando ? "Carregando agenda..." : "Sem eventos neste dia.",
            });
            return;
        }

        const lista = secao.createEl("ul", { cls: "brain-agenda-lista" });
        for (const evento of eventos) {
            const li = lista.createEl("li", { cls: "brain-agenda-evento" });

            const principal = li.createDiv({ cls: "brain-agenda-evento-titulo" });
            // Título e local são texto de terceiros: sempre setText, nunca innerHTML.
            principal.setText(formatarLinhaEvento(evento));

            if (evento.local && evento.local.trim()) {
                const localEl = li.createDiv({ cls: "brain-agenda-evento-local" });
                localEl.setText(evento.local.trim());
            }
        }
    }

    private renderizarRodape(raiz: HTMLElement): void {
        const rodape = raiz.createDiv({ cls: "brain-agenda-rodape" });
        const btnNota = rodape.createEl("button", {
            cls: "brain-agenda-btn-nota",
            text: "Criar nota de hoje",
            attr: { type: "button" },
        });
        btnNota.addEventListener("click", () => {
            void this.abrirOuCriarNotaDeHoje();
        });
    }
}

async function abrirViewAgenda(plugin: BrainPainel): Promise<void> {
    const { workspace } = plugin.app;
    const existente = workspace.getLeavesOfType(TIPO_VIEW_AGENDA)[0];
    const folha = existente ?? workspace.getRightLeaf(false);
    if (!folha) return;
    await folha.setViewState({ type: TIPO_VIEW_AGENDA, active: true });
    await workspace.revealLeaf(folha);
}

export function registrarAgenda(plugin: BrainPainel): void {
    plugin.registerView(TIPO_VIEW_AGENDA, (leaf) => new ViewAgenda(leaf, plugin));
    plugin.addCommand({
        id: "abrir-agenda",
        name: "Abrir Agenda",
        callback: () => {
            void abrirViewAgenda(plugin);
        },
    });
}
