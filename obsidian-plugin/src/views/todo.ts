import { App, ItemView, Modal, Notice, setIcon, type WorkspaceLeaf } from "obsidian";
import type BrainPainel from "../main";
import {
    agruparPendencias,
    analisarPrazo,
    CATEGORIA_PADRAO,
    extrairNomesCategorias,
    formatarCabecalhoCategoria,
    formatarIdade,
    hojeIso,
    montarArgsAdicionar,
    type CategoriaPendencias,
    type ItemPendencia,
    type RespostaAdicionarPendencia,
    type RespostaConcluirPendencia,
    type RespostaListarPendencias,
    type RespostaRemoverPendencia,
} from "./todo-modelo";

export const TIPO_VIEW_TODO = "brain-todo";

const DEBOUNCE_MODIFICACAO_MS = 400;

function extrairMensagemErro(erro: unknown): string {
    return erro instanceof Error ? erro.message : String(erro);
}

/** Modal simples de confirmação antes de remover uma pendência. */
class ModalConfirmarRemocao extends Modal {
    private resolvido = false;

    constructor(
        app: App,
        private readonly textoPendencia: string,
        private readonly aoDecidir: (confirmado: boolean) => void,
    ) {
        super(app);
    }

    onOpen(): void {
        const { contentEl } = this;
        contentEl.empty();
        contentEl.addClass("brain-todo-modal");

        contentEl.createEl("h3", { text: "Remover pendência?" });
        const resumo = contentEl.createEl("p", { cls: "brain-todo-modal-texto" });
        // Texto da pendência vem do usuário/vault: sempre setText, nunca innerHTML.
        resumo.setText(this.textoPendencia);

        const acoes = contentEl.createDiv({ cls: "brain-todo-modal-acoes" });
        const btnCancelar = acoes.createEl("button", { text: "Cancelar", attr: { type: "button" } });
        btnCancelar.addEventListener("click", () => this.finalizar(false));

        const btnRemover = acoes.createEl("button", {
            text: "Remover",
            cls: "mod-warning",
            attr: { type: "button" },
        });
        btnRemover.addEventListener("click", () => this.finalizar(true));
    }

    onClose(): void {
        if (!this.resolvido) {
            this.resolvido = true;
            this.aoDecidir(false);
        }
        this.contentEl.empty();
    }

    private finalizar(confirmado: boolean): void {
        if (this.resolvido) return;
        this.resolvido = true;
        this.close();
        this.aoDecidir(confirmado);
    }
}

function confirmarRemocao(app: App, textoPendencia: string): Promise<boolean> {
    return new Promise((resolve) => {
        new ModalConfirmarRemocao(app, textoPendencia, resolve).open();
    });
}

export class ViewTodo extends ItemView {
    private categorias: CategoriaPendencias[] = [];
    private carregando = false;
    private ocupado = false;
    private erro: string | null = null;
    private requisicaoAtual = 0;
    private timerDebounce: ReturnType<typeof setTimeout> | null = null;

    // Referências persistentes do formulário evitam perder o que o usuário está
    // digitando quando pendencias.md é modificado em segundo plano.
    private inputTexto!: HTMLInputElement;
    private selectCategoria!: HTMLSelectElement;
    // Referência direta ao <option> "+ Nova categoria..." para nunca colidir com nomes reais.
    private opcaoNovaCategoria: HTMLOptionElement | null = null;
    private inputNovaCategoria!: HTMLInputElement;
    private btnAdicionar!: HTMLButtonElement;
    private btnAtualizar!: HTMLButtonElement;
    private caixaErro!: HTMLDivElement;
    private containerLista!: HTMLDivElement;

    constructor(leaf: WorkspaceLeaf, private readonly plugin: BrainPainel) {
        super(leaf);
    }

    getViewType(): string {
        return TIPO_VIEW_TODO;
    }

    getDisplayText(): string {
        return "To-do";
    }

    getIcon(): string {
        return "check-square";
    }

    async onOpen(): Promise<void> {
        this.construirEstrutura();

        // Recarrega automaticamente quando pendencias.md mudar no vault (ex.: editado à mão ou pelo CLI).
        this.registerEvent(
            this.app.vault.on("modify", (arquivo) => {
                if (arquivo.path === "pendencias.md") {
                    this.agendarAtualizacao();
                }
            }),
        );

        await this.carregar();
    }

    async onClose(): Promise<void> {
        if (this.timerDebounce !== null) {
            clearTimeout(this.timerDebounce);
            this.timerDebounce = null;
        }
        this.contentEl.empty();
    }

    private construirEstrutura(): void {
        const raiz = this.contentEl;
        raiz.empty();
        raiz.addClass("brain-todo-view");

        // Cabeçalho com título e botão de atualizar.
        const cabecalho = raiz.createDiv({ cls: "brain-todo-cabecalho" });
        cabecalho.createEl("span", { text: "To-do", cls: "brain-todo-titulo" });

        this.btnAtualizar = cabecalho.createEl("button", {
            cls: "clickable-icon brain-todo-btn-atualizar",
            attr: { type: "button", "aria-label": "Atualizar pendências" },
        });
        setIcon(this.btnAtualizar, "refresh-cw");
        this.btnAtualizar.addEventListener("click", () => {
            void this.carregar();
        });

        // Formulário para adicionar nova tarefa.
        const form = raiz.createEl("form", { cls: "brain-todo-form" });
        this.inputTexto = form.createEl("input", {
            cls: "brain-todo-input",
            attr: {
                type: "text",
                placeholder: "Nova tarefa...",
                "aria-label": "Nova tarefa",
            },
        });

        const linhaControles = form.createDiv({ cls: "brain-todo-form-controles" });
        this.selectCategoria = linhaControles.createEl("select", {
            cls: "dropdown brain-todo-select",
            attr: { "aria-label": "Categoria" },
        });
        this.selectCategoria.addEventListener("change", () => {
            this.atualizarVisibilidadeNovaCategoria(true);
        });

        this.btnAdicionar = linhaControles.createEl("button", {
            text: "Adicionar",
            cls: "mod-cta brain-todo-btn-adicionar",
            attr: { type: "submit" },
        });

        this.inputNovaCategoria = form.createEl("input", {
            cls: "brain-todo-input brain-todo-input-categoria is-hidden",
            attr: {
                type: "text",
                placeholder: "Nome da nova categoria...",
                "aria-label": "Nome da nova categoria",
            },
        });

        form.addEventListener("submit", (evento) => {
            evento.preventDefault();
            void this.adicionarPendencia();
        });

        this.caixaErro = raiz.createDiv({ cls: "brain-todo-erro is-hidden" });
        this.containerLista = raiz.createDiv({ cls: "brain-todo-lista" });

        this.atualizarOpcoesCategoria();
    }

    private agendarAtualizacao(): void {
        if (this.timerDebounce !== null) {
            clearTimeout(this.timerDebounce);
        }
        this.timerDebounce = setTimeout(() => {
            this.timerDebounce = null;
            void this.carregar();
        }, DEBOUNCE_MODIFICACAO_MS);
    }

    private async carregar(): Promise<void> {
        const idReq = ++this.requisicaoAtual;
        this.carregando = true;
        this.atualizarEstadoBotoes();

        try {
            const resposta = await this.plugin.brainJson<RespostaListarPendencias>([
                "pendencias",
                "listar",
                "--json",
            ]);
            // Ignora respostas antigas se uma nova busca já foi disparada.
            if (idReq !== this.requisicaoAtual) return;
            this.categorias = Array.isArray(resposta.categorias) ? resposta.categorias : [];
            this.erro = null;
        } catch (erro) {
            if (idReq !== this.requisicaoAtual) return;
            this.erro = `Não consegui carregar as pendências: ${extrairMensagemErro(erro)}`;
        } finally {
            if (idReq === this.requisicaoAtual) {
                this.carregando = false;
                this.atualizarEstadoBotoes();
                this.atualizarOpcoesCategoria();
                this.renderizarLista();
            }
        }
    }

    private estaEmNovaCategoria(): boolean {
        const selecionada = this.selectCategoria.selectedOptions[0];
        return selecionada !== undefined && selecionada === this.opcaoNovaCategoria;
    }

    private obterCategoriaEscolhida(): string {
        if (this.estaEmNovaCategoria()) {
            return this.inputNovaCategoria.value.trim() || CATEGORIA_PADRAO;
        }
        return this.selectCategoria.value.trim() || CATEGORIA_PADRAO;
    }

    private async adicionarPendencia(): Promise<void> {
        if (this.ocupado) return;
        const texto = this.inputTexto.value.trim();
        if (!texto) {
            this.inputTexto.focus();
            return;
        }

        const criandoNova = this.estaEmNovaCategoria();
        if (criandoNova && !this.inputNovaCategoria.value.trim()) {
            this.inputNovaCategoria.focus();
            new Notice("Digite o nome da nova categoria.");
            return;
        }

        const categoria = this.obterCategoriaEscolhida();
        this.ocupado = true;
        this.erro = null;
        this.atualizarEstadoBotoes();
        this.renderizarErro();

        try {
            const args = montarArgsAdicionar({ categoria, texto });
            await this.plugin.brainJson<RespostaAdicionarPendencia>(args);
            this.inputTexto.value = "";
            if (criandoNova) {
                this.inputNovaCategoria.value = "";
            }
            await this.carregar();
            // Mantém selecionada a categoria que o usuário acabou de usar.
            this.selecionarCategoriaSeExistir(categoria);
        } catch (erro) {
            this.erro = `Não consegui adicionar a pendência: ${extrairMensagemErro(erro)}`;
            this.renderizarErro();
        } finally {
            this.ocupado = false;
            this.atualizarEstadoBotoes();
        }
    }

    private async concluirPendencia(item: ItemPendencia, checkbox: HTMLInputElement): Promise<void> {
        if (this.ocupado) {
            checkbox.checked = false;
            return;
        }
        this.ocupado = true;
        this.erro = null;
        this.atualizarEstadoBotoes();
        this.renderizarErro();

        try {
            await this.plugin.brainJson<RespostaConcluirPendencia>([
                "pendencias",
                "concluir",
                "--id",
                item.id,
                "--json",
            ]);
            await this.carregar();
        } catch (erro) {
            checkbox.checked = false;
            this.erro = `Não consegui concluir a pendência: ${extrairMensagemErro(erro)}`;
            this.renderizarErro();
        } finally {
            this.ocupado = false;
            this.atualizarEstadoBotoes();
        }
    }

    private async removerPendencia(item: ItemPendencia): Promise<void> {
        if (this.ocupado) return;
        const confirmado = await confirmarRemocao(this.app, item.texto);
        if (!confirmado) return;

        this.ocupado = true;
        this.erro = null;
        this.atualizarEstadoBotoes();
        this.renderizarErro();

        try {
            await this.plugin.brainJson<RespostaRemoverPendencia>([
                "pendencias",
                "remover",
                "--id",
                item.id,
                "--json",
            ]);
            await this.carregar();
        } catch (erro) {
            this.erro = `Não consegui remover a pendência: ${extrairMensagemErro(erro)}`;
            this.renderizarErro();
        } finally {
            this.ocupado = false;
            this.atualizarEstadoBotoes();
        }
    }

    private atualizarOpcoesCategoria(): void {
        const estavaEmNova = this.estaEmNovaCategoria();
        const valorAnterior = estavaEmNova ? null : this.selectCategoria.value;
        const nomes = extrairNomesCategorias(this.categorias);

        this.selectCategoria.empty();
        const opcoesReais: HTMLOptionElement[] = [];
        for (const nome of nomes) {
            const opt = this.selectCategoria.createEl("option", { value: nome });
            opt.setText(nome);
            opcoesReais.push(opt);
        }

        // Identificada pela referência do elemento (e dataset), nunca por um valor sentinela.
        const optNova = this.selectCategoria.createEl("option", {
            value: "",
            attr: { "data-nova-categoria": "true" },
        });
        optNova.setText("+ Nova categoria...");
        this.opcaoNovaCategoria = optNova;

        if (estavaEmNova) {
            optNova.selected = true;
        } else {
            const correspondente = valorAnterior !== null
                ? opcoesReais.find((o) => o.value === valorAnterior)
                : undefined;
            const alvo = correspondente ?? opcoesReais[0];
            if (alvo) {
                alvo.selected = true;
            }
        }
        this.atualizarVisibilidadeNovaCategoria(false);
    }

    private selecionarCategoriaSeExistir(nome: string): void {
        for (const opcao of Array.from(this.selectCategoria.options)) {
            if (opcao !== this.opcaoNovaCategoria && opcao.value === nome) {
                opcao.selected = true;
                this.atualizarVisibilidadeNovaCategoria(false);
                return;
            }
        }
    }

    private atualizarVisibilidadeNovaCategoria(focar: boolean): void {
        const ehNova = this.estaEmNovaCategoria();
        this.inputNovaCategoria.toggleClass("is-hidden", !ehNova);
        if (ehNova && focar) {
            this.inputNovaCategoria.focus();
        }
    }

    private atualizarEstadoBotoes(): void {
        const desabilitado = this.ocupado;
        this.btnAdicionar.disabled = desabilitado;
        this.btnAtualizar.disabled = this.carregando;
        this.btnAtualizar.toggleClass("brain-todo-girando", this.carregando);
    }

    private renderizarErro(): void {
        this.caixaErro.empty();
        if (!this.erro) {
            this.caixaErro.addClass("is-hidden");
            return;
        }
        this.caixaErro.removeClass("is-hidden");
        this.caixaErro.setText(this.erro);
    }

    private renderizarLista(): void {
        this.renderizarErro();
        this.containerLista.empty();

        const grupos = agruparPendencias(this.categorias);
        if (grupos.length === 0) {
            if (!this.erro) {
                this.containerLista.createDiv({
                    cls: "brain-todo-vazio",
                    text: this.carregando ? "Carregando pendências..." : "Nenhuma pendência aberta.",
                });
            }
            return;
        }

        const hoje = hojeIso();

        for (const grupo of grupos) {
            const secao = this.containerLista.createDiv({ cls: "brain-todo-grupo" });
            const cabecalho = secao.createDiv({ cls: "brain-todo-grupo-cabecalho" });
            cabecalho.setText(formatarCabecalhoCategoria(grupo.nome, grupo.total));

            const listaEl = secao.createEl("ul", { cls: "brain-todo-itens" });
            for (const item of grupo.itens) {
                this.renderizarItem(listaEl, item, hoje);
            }
        }
    }

    private renderizarItem(listaEl: HTMLUListElement, item: ItemPendencia, hoje: string): void {
        const li = listaEl.createEl("li", { cls: "brain-todo-item" });

        const checkbox = li.createEl("input", {
            cls: "task-list-item-checkbox brain-todo-checkbox",
            attr: { type: "checkbox", "aria-label": `Concluir: ${item.texto}` },
        });
        checkbox.checked = item.feito;
        checkbox.addEventListener("change", () => {
            if (checkbox.checked) {
                void this.concluirPendencia(item, checkbox);
            }
        });

        const corpo = li.createDiv({ cls: "brain-todo-item-corpo" });
        const textoEl = corpo.createDiv({ cls: "brain-todo-item-texto" });
        // Texto da pendência é conteúdo externo: sempre setText, nunca innerHTML.
        textoEl.setText(item.texto);

        const idade = formatarIdade(item.criadaEm, hoje);
        const prazo = analisarPrazo(item.prazo, item.hora, hoje);

        if (idade || prazo) {
            const meta = corpo.createDiv({ cls: "brain-todo-item-meta" });
            if (idade) {
                const spanIdade = meta.createSpan({ cls: "brain-todo-idade" });
                spanIdade.setText(idade);
            }
            if (prazo) {
                const classesPrazo = ["brain-todo-prazo"];
                if (prazo.vencido) classesPrazo.push("brain-todo-prazo--vencido");
                else if (prazo.venceHoje) classesPrazo.push("brain-todo-prazo--hoje");

                const spanPrazo = meta.createSpan({ cls: classesPrazo.join(" ") });
                spanPrazo.setText(prazo.rotulo);
            }
        }

        const btnRemover = li.createEl("button", {
            cls: "clickable-icon brain-todo-btn-remover",
            attr: { type: "button", "aria-label": `Remover: ${item.texto}` },
        });
        setIcon(btnRemover, "trash-2");
        btnRemover.addEventListener("click", () => {
            void this.removerPendencia(item);
        });
    }
}

async function abrirViewTodo(plugin: BrainPainel): Promise<void> {
    const { workspace } = plugin.app;
    const existente = workspace.getLeavesOfType(TIPO_VIEW_TODO)[0];
    const folha = existente ?? workspace.getRightLeaf(false);
    if (!folha) return;
    await folha.setViewState({ type: TIPO_VIEW_TODO, active: true });
    await workspace.revealLeaf(folha);
}

export function registrarTodo(plugin: BrainPainel): void {
    plugin.registerView(TIPO_VIEW_TODO, (leaf) => new ViewTodo(leaf, plugin));
    plugin.addCommand({
        id: "abrir-todo",
        name: "Abrir To-do",
        callback: () => {
            void abrirViewTodo(plugin);
        },
    });
}
