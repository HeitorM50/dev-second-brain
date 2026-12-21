// Lateral "Reels": as propostas que os Reels geraram, no mesmo visual do To-do.
//
// Duas listas, vindas de `brain reels propostas listar --json`:
// - Setup: linhas de reels/propostas.md. Checkbox = "já apliquei"; lixeira = descartar.
//   O botão de copiar monta o pedido para colar numa sessão do Claude, que é quem aplica.
// - Front-supremo: itens que a avaliação criou na inbox do laboratório. Só leitura aqui:
//   quem decide é o /front-consolidar, dentro do laboratório.
//
// Reutiliza as classes `brain-todo-*` para ficar igual ao To-do sem duplicar CSS.
import { ItemView, Notice, setIcon, type WorkspaceLeaf } from "obsidian";
import type BrainPainel from "../main";

export const TIPO_VIEW_REELS = "brain-reels";

const DEBOUNCE_MODIFICACAO_MS = 400;
// A inbox do front-supremo fica fora do vault: o Obsidian não avisa quando ela muda.
const RECARGA_PERIODICA_MS = 5 * 60_000;

type PropostaSetup = { id: string; tipo: string; titulo: string; porque: string; nota: string | null };
type PropostaFront = { arquivo: string; titulo: string; tipo: string; nota: string | null };
type RespostaPropostas = { setup: PropostaSetup[]; front: PropostaFront[] };

function extrairMensagemErro(erro: unknown): string {
    return erro instanceof Error ? erro.message : String(erro);
}

/** Texto para colar numa sessão: o Claude acha os detalhes no bloco de avaliação da nota. */
export function montarPedido(p: PropostaSetup): string {
    const onde = p.nota ? ` Os detalhes estão no bloco "Avaliação" de ~/second-brain/${p.nota}.` : "";
    return `Aplica a proposta do Reel (${p.tipo}): ${p.titulo}. Por quê: ${p.porque}.${onde} `
        + `Mostra o diff antes de aplicar. Depois, marca a proposta ${p.id} como concluída com `
        + `\`brain reels propostas concluir --id ${p.id}\`.`;
}

export class ViewReels extends ItemView {
    private dados: RespostaPropostas = { setup: [], front: [] };
    private erro: string | null = null;
    private carregando = false;
    private ocupado = false;
    private requisicaoAtual = 0;
    private timerDebounce: ReturnType<typeof setTimeout> | null = null;
    private btnAtualizar!: HTMLButtonElement;
    private caixaErro!: HTMLDivElement;
    private containerLista!: HTMLDivElement;

    constructor(leaf: WorkspaceLeaf, private readonly plugin: BrainPainel) {
        super(leaf);
    }

    getViewType(): string {
        return TIPO_VIEW_REELS;
    }

    getDisplayText(): string {
        return "Reels";
    }

    getIcon(): string {
        return "clapperboard";
    }

    async onOpen(): Promise<void> {
        const raiz = this.contentEl;
        raiz.empty();
        raiz.addClass("brain-todo-view", "brain-reels-view");

        const cabecalho = raiz.createDiv({ cls: "brain-todo-cabecalho" });
        cabecalho.createEl("span", { text: "Propostas dos Reels", cls: "brain-todo-titulo" });
        this.btnAtualizar = cabecalho.createEl("button", {
            cls: "clickable-icon brain-todo-btn-atualizar",
            attr: { type: "button", "aria-label": "Atualizar propostas" },
        });
        setIcon(this.btnAtualizar, "refresh-cw");
        this.btnAtualizar.addEventListener("click", () => void this.carregar());

        this.caixaErro = raiz.createDiv({ cls: "brain-todo-erro is-hidden" });
        this.containerLista = raiz.createDiv({ cls: "brain-todo-lista" });

        // Recarrega quando o motor (ou o Heitor) mexe nas propostas ou numa nota de Reel.
        this.registerEvent(
            this.app.vault.on("modify", (arquivo) => {
                if (arquivo.path.startsWith("reels/")) this.agendarAtualizacao();
            }),
        );
        this.registerInterval(window.setInterval(() => void this.carregar(), RECARGA_PERIODICA_MS));

        await this.carregar();
    }

    async onClose(): Promise<void> {
        if (this.timerDebounce !== null) clearTimeout(this.timerDebounce);
        this.contentEl.empty();
    }

    private agendarAtualizacao(): void {
        if (this.timerDebounce !== null) clearTimeout(this.timerDebounce);
        this.timerDebounce = setTimeout(() => {
            this.timerDebounce = null;
            void this.carregar();
        }, DEBOUNCE_MODIFICACAO_MS);
    }

    private async carregar(): Promise<void> {
        const idReq = ++this.requisicaoAtual;
        this.carregando = true;
        this.btnAtualizar.toggleClass("brain-todo-girando", true);
        try {
            const resposta = await this.plugin.brainJson<RespostaPropostas>(["reels", "propostas", "listar", "--json"]);
            if (idReq !== this.requisicaoAtual) return; // chegou uma resposta mais nova
            this.dados = {
                setup: Array.isArray(resposta.setup) ? resposta.setup : [],
                front: Array.isArray(resposta.front) ? resposta.front : [],
            };
            this.erro = null;
        } catch (erro) {
            if (idReq !== this.requisicaoAtual) return;
            this.erro = `Não consegui carregar as propostas: ${extrairMensagemErro(erro)}`;
        } finally {
            if (idReq === this.requisicaoAtual) {
                this.carregando = false;
                this.btnAtualizar.toggleClass("brain-todo-girando", false);
                this.renderizar();
            }
        }
    }

    private async marcar(p: PropostaSetup, acao: "concluir" | "descartar", checkbox?: HTMLInputElement): Promise<void> {
        if (this.ocupado) {
            if (checkbox) checkbox.checked = false;
            return;
        }
        this.ocupado = true;
        try {
            await this.plugin.brainJson(["reels", "propostas", acao, "--id", p.id, "--json"]);
            await this.carregar();
        } catch (erro) {
            if (checkbox) checkbox.checked = false;
            this.erro = `Não consegui ${acao} a proposta: ${extrairMensagemErro(erro)}`;
            this.renderizarErro();
        } finally {
            this.ocupado = false;
        }
    }

    private abrirNota(nota: string | null): void {
        if (!nota) {
            new Notice("Essa proposta não tem nota de Reel ligada.");
            return;
        }
        void this.app.workspace.openLinkText(nota, "", false);
    }

    private renderizarErro(): void {
        this.caixaErro.empty();
        this.caixaErro.toggleClass("is-hidden", !this.erro);
        if (this.erro) this.caixaErro.setText(this.erro);
    }

    private renderizar(): void {
        this.renderizarErro();
        this.containerLista.empty();
        const { setup, front } = this.dados;

        if (setup.length === 0 && front.length === 0) {
            if (!this.erro) {
                this.containerLista.createDiv({
                    cls: "brain-todo-vazio",
                    text: this.carregando ? "Carregando propostas..." : "Nenhuma proposta dos Reels por enquanto.",
                });
            }
            return;
        }

        if (setup.length > 0) {
            const lista = this.secao(`Setup (${setup.length})`);
            for (const p of setup) this.itemSetup(lista, p);
        }
        if (front.length > 0) {
            const lista = this.secao(`Front-supremo · /front-consolidar (${front.length})`);
            for (const p of front) this.itemFront(lista, p);
        }
    }

    private secao(titulo: string): HTMLUListElement {
        const secao = this.containerLista.createDiv({ cls: "brain-todo-grupo" });
        secao.createDiv({ cls: "brain-todo-grupo-cabecalho", text: titulo });
        return secao.createEl("ul", { cls: "brain-todo-itens" });
    }

    /** Título clicável (abre a nota do Reel) e a linha de metadados. Texto externo: só setText. */
    private corpo(li: HTMLLIElement, titulo: string, tipo: string, detalhe: string, nota: string | null): void {
        const corpo = li.createDiv({ cls: "brain-todo-item-corpo" });
        const textoEl = corpo.createDiv({ cls: "brain-todo-item-texto brain-reels-titulo" });
        textoEl.setText(titulo);
        textoEl.setAttr("title", nota ? "Abrir a nota do Reel" : "");
        textoEl.addEventListener("click", () => this.abrirNota(nota));

        const meta = corpo.createDiv({ cls: "brain-todo-item-meta" });
        if (tipo) meta.createSpan({ cls: "brain-reels-tipo", text: tipo });
        if (detalhe) meta.createSpan({ text: detalhe });
    }

    private itemSetup(lista: HTMLUListElement, p: PropostaSetup): void {
        const li = lista.createEl("li", { cls: "brain-todo-item" });
        const checkbox = li.createEl("input", {
            cls: "task-list-item-checkbox brain-todo-checkbox",
            attr: { type: "checkbox", "aria-label": `Marcar como aplicada: ${p.titulo}` },
        });
        checkbox.addEventListener("change", () => {
            if (checkbox.checked) void this.marcar(p, "concluir", checkbox);
        });

        this.corpo(li, p.titulo, p.tipo, p.porque, p.nota);

        const btnCopiar = li.createEl("button", {
            cls: "clickable-icon brain-reels-btn",
            attr: { type: "button", "aria-label": "Copiar pedido para aplicar numa sessão" },
        });
        setIcon(btnCopiar, "copy");
        btnCopiar.addEventListener("click", () => {
            void navigator.clipboard.writeText(montarPedido(p)).then(
                () => new Notice("Pedido copiado: cole numa sessão do Claude."),
                () => new Notice("Não consegui copiar."),
            );
        });

        const btnDescartar = li.createEl("button", {
            cls: "clickable-icon brain-todo-btn-remover",
            attr: { type: "button", "aria-label": `Descartar: ${p.titulo}` },
        });
        setIcon(btnDescartar, "trash-2");
        btnDescartar.addEventListener("click", () => void this.marcar(p, "descartar"));
    }

    private itemFront(lista: HTMLUListElement, p: PropostaFront): void {
        const li = lista.createEl("li", { cls: "brain-todo-item" });
        const icone = li.createSpan({ cls: "brain-reels-icone-front" });
        setIcon(icone, "palette");
        this.corpo(li, p.titulo, p.tipo, "na inbox do laboratório", p.nota);
    }
}

async function abrirViewReels(plugin: BrainPainel): Promise<void> {
    const { workspace } = plugin.app;
    const folha = workspace.getLeavesOfType(TIPO_VIEW_REELS)[0] ?? workspace.getRightLeaf(false);
    if (!folha) return;
    await folha.setViewState({ type: TIPO_VIEW_REELS, active: true });
    await workspace.revealLeaf(folha);
}

export function registrarReels(plugin: BrainPainel): void {
    plugin.registerView(TIPO_VIEW_REELS, (leaf) => new ViewReels(leaf, plugin));
    plugin.addCommand({
        id: "abrir-reels",
        name: "Abrir propostas dos Reels",
        callback: () => void abrirViewReels(plugin),
    });
}
