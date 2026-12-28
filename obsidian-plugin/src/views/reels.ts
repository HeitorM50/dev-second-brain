// Lateral "Reels": um card por Reel que chegou, vindo de `brain reels cards --json`.
//
// - Proposta: o que o Reel diz, onde entra, o que fazer, e os botões Implementar e Descartar.
// - Guardados e descartados: o que o Reel diz, por que ficou de fora, o que mudaria isso, e
//   "Discordo", que manda o argumento do Heitor para uma nova avaliação.
// - Guardados: também têm "Implementar mesmo assim", que pergunta em qual projeto.
// - Na fila: uma linha com a situação, para nenhum Reel sumir calado.
//
// Implementar abre um Claude no Orca, num worktree do projeto certo (`brain reels implementar`).
// Todo texto daqui veio de um Reel ou de um modelo: entra só por setText, nunca como HTML.
import { ItemView, Modal, Notice, setIcon, type WorkspaceLeaf } from "obsidian";
import type BrainPainel from "../main";

export const TIPO_VIEW_REELS = "brain-reels";

const DEBOUNCE_MODIFICACAO_MS = 400;
// O estado fica em .brain/, que o Obsidian não observa.
const RECARGA_PERIODICA_MS = 5 * 60_000;

type Conteudo = {
    titulo: string; oQueDiz: string; motivo: string; oQueMudar: string; onde: string;
    arquivos: { caminho: string; o_que_muda: string }[]; passos: string[]; risco: string;
    assunto?: string; porQueNao?: string; mudariaSe?: string;
};
type Card = {
    codigo: string; nota: string; url: string; titulo: string;
    autor: string; recebidoEm: string; capa: string; conversa: { argumento: string; resposta: string }[];
    etapa: "fila" | "falhou" | "aplicar" | "guardar" | "descartar";
    situacao: string; destino: string; conteudo: Conteudo | null; implementando: boolean;
};
type Destino = { id: string; nome: string };

const SECOES: [string, (c: Card) => boolean][] = [
    ["Em andamento", c => c.implementando],
    ["Para decidir", c => c.etapa === "aplicar" && !c.implementando],
    ["Na fila", c => c.etapa === "fila" || c.etapa === "falhou"],
    ["Guardados", c => c.etapa === "guardar" && !c.implementando],
    ["Descartados pelo agente", c => c.etapa === "descartar"],
];

const NOME_DESTINO: Record<string, string> = { setup: "seu ambiente (~/.claude)" };

const POR_QUE_NAO: Record<string, string> = {
    ja_coberto: "Já coberto", sem_projeto: "Nenhum projeto usa hoje",
    falta_detalhe: "Falta detalhe para aplicar", arriscado: "Arriscado",
};
// O mesmo limite do motor (MAX_ARGUMENTO).
const MAX_ARGUMENTO = 2000;

/** "chegou hoje", "chegou ontem", "chegou há 3 dias", contando dias do calendário. */
function chegou(iso: string): string {
    const meiaNoite = (d: Date): number => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    const dias = Math.round((meiaNoite(new Date()) - meiaNoite(new Date(iso))) / 86_400_000);
    return dias <= 0 ? "chegou hoje" : dias === 1 ? "chegou ontem" : `chegou há ${dias} dias`;
}

function mensagem(erro: unknown): string {
    return erro instanceof Error ? erro.message : String(erro);
}

/** Escreve o texto trocando só os trechos entre crases por <code>. Nada mais é interpretado. */
function textoComCodigo(el: HTMLElement, texto: string): void {
    texto.split(/`([^`]+)`/).forEach((parte, i) => {
        if (i % 2 === 1) el.createEl("code", { text: parte });
        else if (parte) el.appendText(parte);
    });
}

export class ViewReels extends ItemView {
    private cards: Card[] = [];
    private destinos: Destino[] = [];
    private erro: string | null = null;
    private carregou = false;
    /** Códigos com um comando rodando: os botões do card ficam travados. */
    private readonly ocupados = new Set<string>();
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
        cabecalho.createEl("span", { text: "Reels", cls: "brain-todo-titulo" });
        this.btnAtualizar = cabecalho.createEl("button", {
            cls: "clickable-icon brain-todo-btn-atualizar",
            attr: { type: "button", "aria-label": "Atualizar Reels" },
        });
        setIcon(this.btnAtualizar, "refresh-cw");
        this.btnAtualizar.addEventListener("click", () => void this.carregar());

        this.caixaErro = raiz.createDiv({ cls: "brain-todo-erro is-hidden", attr: { role: "alert" } });
        this.containerLista = raiz.createDiv({ cls: "brain-todo-lista" });

        // A avaliação sempre escreve na nota do Reel; um Reel novo cria a nota.
        const aoMudar = (arquivo: { path: string }): void => {
            if (arquivo.path.startsWith("reels/")) this.agendarAtualizacao();
        };
        this.registerEvent(this.app.vault.on("modify", aoMudar));
        this.registerEvent(this.app.vault.on("create", aoMudar));
        this.registerInterval(window.setInterval(() => void this.carregar(), RECARGA_PERIODICA_MS));

        this.renderizar();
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
        this.btnAtualizar.toggleClass("brain-todo-girando", true);
        try {
            const { cards, destinos } = await this.plugin.brainJson<{ cards: Card[]; destinos: Destino[] }>(["reels", "cards", "--json"]);
            if (idReq !== this.requisicaoAtual) return; // chegou uma resposta mais nova
            this.cards = Array.isArray(cards) ? cards : [];
            this.destinos = Array.isArray(destinos) ? destinos : [];
            this.erro = null;
        } catch (erro) {
            if (idReq !== this.requisicaoAtual) return;
            this.erro = `Não consegui carregar os Reels: ${mensagem(erro)}`;
        }
        this.carregou = true;
        this.btnAtualizar.toggleClass("brain-todo-girando", false);
        this.renderizar();
    }

    /** Roda um comando para o card, com os botões travados até a lista voltar atualizada. */
    private async agir(card: Card, args: string[], feito: string): Promise<void> {
        if (this.ocupados.has(card.codigo)) return;
        this.ocupados.add(card.codigo);
        this.renderizar();
        try {
            await this.plugin.brainJson(
                ["reels", ...args, "--json"],
                { env: { BRAIN_ORCA_BIN: this.plugin.config.orcaBin }, timeoutMs: 180_000 },
            );
            new Notice(feito);
            await this.carregar();
        } catch (erro) {
            this.erro = mensagem(erro);
        } finally {
            this.ocupados.delete(card.codigo);
            this.renderizar();
        }
    }

    private confirmarImplementar(card: Card): void {
        const modal = new Modal(this.app);
        const setup = card.destino === "setup";
        modal.titleEl.setText("Implementar no Orca");
        modal.contentEl.createEl("p", { text: card.titulo });
        modal.contentEl.createEl("p", {
            text: setup
                ? "Abre um Claude na sua pasta pessoal. Aqui não há worktree para isolar: ele recebe a ordem de mostrar o diff e esperar seu ok."
                : `Cria um worktree em ${card.destino} e abre um Claude com esta proposta. Ele recebe a ordem de não commitar: você revisa o diff.`,
        });
        const botoes = modal.contentEl.createDiv({ cls: "brain-fila-modal-botoes" });
        botoes.createEl("button", { text: "Cancelar" }).addEventListener("click", () => modal.close());
        const confirmar = botoes.createEl("button", { cls: "mod-cta", text: setup ? "Abrir sessão" : "Criar worktree" });
        confirmar.addEventListener("click", () => {
            modal.close();
            void this.agir(card, ["implementar", card.codigo], "Sessão aberta no Orca.");
        });
        modal.open();
    }

    /** Guardado não tem destino nem passos: ele escolhe o projeto e a sessão começa por um plano. */
    private confirmarGuardado(card: Card): void {
        const modal = new Modal(this.app);
        modal.titleEl.setText("Implementar mesmo assim");
        modal.contentEl.createEl("p", { text: card.titulo });
        const campo = modal.contentEl.createEl("label", { cls: "brain-reels-campo" });
        campo.createSpan({ text: "Em qual projeto?" });
        const select = campo.createEl("select", { cls: "dropdown" });
        select.createEl("option", { text: "Escolha…", attr: { value: "" } });
        for (const d of this.destinos) select.createEl("option", { text: d.nome, attr: { value: d.id } });
        const aviso = modal.contentEl.createEl("p");
        const botoes = modal.contentEl.createDiv({ cls: "brain-fila-modal-botoes" });
        botoes.createEl("button", { text: "Cancelar" }).addEventListener("click", () => modal.close());
        const confirmar = botoes.createEl("button", { cls: "mod-cta" });
        const atualizar = (): void => {
            const setup = select.value === "setup";
            confirmar.disabled = !select.value;
            confirmar.setText(setup ? "Abrir sessão" : "Criar worktree");
            aviso.setText(`${setup
                ? "Abre um Claude na sua pasta pessoal, sem worktree para isolar."
                : "Cria um worktree e abre um Claude no projeto."
            } O agente não definiu onde esta ideia entra: a sessão recebe a ordem de mostrar um plano e esperar seu ok.`);
        };
        select.addEventListener("change", atualizar);
        atualizar();
        confirmar.addEventListener("click", () => {
            modal.close();
            void this.agir(card, ["implementar", card.codigo, "--em", select.value], "Sessão aberta no Orca.");
        });
        modal.open();
    }

    /** O modal só fecha quando dá certo: um erro não pode apagar o que ele escreveu. */
    private discordar(card: Card): void {
        const modal = new Modal(this.app);
        modal.titleEl.setText("Discordo da avaliação");
        modal.contentEl.createEl("p", { text: card.titulo });
        if (card.conteudo?.motivo) {
            textoComCodigo(modal.contentEl.createEl("p", { cls: "brain-reels-discreto" }), `O avaliador disse: ${card.conteudo.motivo}`);
        }
        const campo = modal.contentEl.createEl("label", { cls: "brain-reels-campo" });
        campo.createSpan({ text: "Por que este Reel cabe?" });
        const texto = campo.createEl("textarea", {
            attr: { rows: "5", maxlength: String(MAX_ARGUMENTO), placeholder: "Ex.: vou refazer o hero do portfólio mês que vem" },
        });
        const aviso = modal.contentEl.createEl("p", { cls: "brain-reels-discreto", attr: { role: "status" } });
        const botoes = modal.contentEl.createDiv({ cls: "brain-fila-modal-botoes" });
        botoes.createEl("button", { text: "Cancelar" }).addEventListener("click", () => modal.close());
        const enviar = botoes.createEl("button", { cls: "mod-cta", text: "Reavaliar" });
        enviar.disabled = true;
        texto.addEventListener("input", () => { enviar.disabled = !texto.value.trim(); });
        enviar.addEventListener("click", () => void (async () => {
            if (this.ocupados.has(card.codigo)) return;
            this.ocupados.add(card.codigo);
            this.renderizar();
            enviar.disabled = texto.disabled = true;
            aviso.setText("Reavaliando. Costuma levar menos de um minuto; se virar proposta, um pouco mais.");
            try {
                const { veredito } = await this.plugin.brainJson<{ veredito: string }>(
                    ["reels", "reavaliar", card.codigo, `--argumento=${texto.value}`, "--json"], { timeoutMs: 600_000 },
                );
                modal.close();
                new Notice(veredito === "aplicar" ? "Você convenceu: virou proposta em Para decidir." : "O avaliador manteve. A resposta está no card.");
                await this.carregar();
            } catch (erro) {
                aviso.setText(mensagem(erro));
                enviar.disabled = texto.disabled = false;
            } finally {
                this.ocupados.delete(card.codigo);
                this.renderizar();
            }
        })());
        modal.open();
        texto.focus();
    }

    private renderizar(): void {
        this.caixaErro.toggleClass("is-hidden", !this.erro);
        this.caixaErro.setText(this.erro ?? "");
        // Redesenhar não pode fechar o que está aberto nem perder a posição da rolagem.
        const rolagem = this.containerLista.scrollTop;
        const abertos = new Set(
            Array.from(this.containerLista.querySelectorAll<HTMLElement>("details[open]")).map(d => d.dataset.codigo),
        );
        this.containerLista.empty();

        if (this.cards.length === 0) {
            if (this.erro) return;
            this.containerLista.createDiv({
                cls: "brain-todo-vazio",
                text: this.carregou ? "Nenhum Reel por aqui. Compartilhe um pelo atalho do iPhone." : "Carregando Reels…",
            });
            return;
        }
        for (const [titulo, filtro] of SECOES) {
            const cards = this.cards.filter(filtro);
            if (cards.length === 0) continue;
            const secao = this.containerLista.createDiv({ cls: "brain-todo-grupo" });
            secao.createDiv({ cls: "brain-todo-grupo-cabecalho", text: `${titulo} (${cards.length})` });
            for (const card of cards) {
                if (card.etapa === "aplicar" || card.implementando) this.cardProposta(secao, card, abertos.has(card.codigo));
                else if (card.etapa === "guardar" || card.etapa === "descartar") this.cardForaDaLista(secao, card);
                else this.cardCompacto(secao, card);
            }
        }
        this.containerLista.scrollTop = rolagem;
    }

    private titulo(pai: HTMLElement, card: Card): void {
        const botao = pai.createEl("button", { cls: "brain-reels-titulo", attr: { type: "button", title: "Abrir a nota do Reel" } });
        botao.setText(card.titulo);
        botao.addEventListener("click", () => void this.app.workspace.openLinkText(card.nota, "", false));
    }

    /** Capa, título, autor e chegada: o que faz lembrar qual vídeo era. */
    private identificacao(pai: HTMLElement, card: Card): void {
        const topo = pai.createDiv({ cls: "brain-reels-topo" });
        if (card.capa) {
            const capa = topo.createEl("img", { cls: "brain-reels-capa", attr: { alt: "", loading: "lazy" } });
            capa.addEventListener("error", () => capa.remove());
            capa.src = this.app.vault.adapter.getResourcePath(card.capa);
        }
        const corpo = topo.createDiv({ cls: "brain-reels-topo-corpo" });
        this.titulo(corpo, card);
        const assunto = card.conteudo?.assunto;
        if (assunto && assunto !== card.titulo) corpo.createEl("p", { cls: "brain-reels-discreto", text: `Reel: ${assunto}` });
        const meta = corpo.createEl("p", { cls: "brain-reels-discreto" });
        meta.appendText([card.autor, chegou(card.recebidoEm)].filter(Boolean).join(" · "));
        if (/^https:\/\/www\.instagram\.com\//.test(card.url)) {
            meta.appendText(" · ");
            meta.createEl("a", { text: "abrir Reel", href: card.url, cls: "external-link" });
        }
    }

    private botao(pai: HTMLElement, card: Card, texto: string, acao: () => void, cls = ""): void {
        const botao = pai.createEl("button", { cls, text: texto, attr: { type: "button" } });
        botao.disabled = this.ocupados.has(card.codigo);
        botao.addEventListener("click", acao);
    }

    private cardProposta(pai: HTMLElement, card: Card, aberto: boolean): void {
        const el = pai.createDiv({ cls: "brain-reels-card" });
        const c = card.conteudo;
        this.identificacao(el, card);
        if (c?.oQueDiz) el.createEl("p", { text: c.oQueDiz });

        const onde = el.createDiv({ cls: "brain-reels-onde" });
        onde.createSpan({ cls: "brain-reels-rotulo", text: "Onde" });
        onde.createEl("strong", { text: NOME_DESTINO[card.destino] ?? card.destino });

        if (c && card.etapa === "guardar") {
            textoComCodigo(el.createEl("p"), "Estava guardado. O plano está na sessão do Orca, esperando seu ok.");
        } else if (c) {
            const detalhes = el.createEl("details", { attr: { "data-codigo": card.codigo } });
            detalhes.open = aberto;
            detalhes.createEl("summary", { text: "O que fazer" });
            if (c.arquivos.length === 0 && c.onde) detalhes.createEl("p", { text: c.onde });
            for (const a of c.arquivos) {
                const linha = detalhes.createDiv({ cls: "brain-reels-arquivo" });
                linha.createEl("code", { text: a.caminho });
                textoComCodigo(linha.createDiv(), a.o_que_muda);
            }
            const passos = detalhes.createEl("ol");
            for (const passo of c.passos) textoComCodigo(passos.createEl("li"), passo);
            textoComCodigo(detalhes.createEl("p"), `Por quê: ${c.motivo}`);
            if (c.risco) textoComCodigo(detalhes.createEl("p"), `Risco: ${c.risco}`);
        }

        const acoes = el.createDiv({ cls: "brain-reels-acoes" });
        if (card.implementando) {
            this.botao(acoes, card, "Concluir", () => void this.agir(card, ["decidir", card.codigo, "concluir"], "Reel concluído."), "mod-cta");
        } else {
            const texto = this.ocupados.has(card.codigo) ? "Aguarde…" : "Implementar";
            this.botao(acoes, card, texto, () => this.confirmarImplementar(card), "mod-cta");
        }
        this.botao(acoes, card, "Descartar", () => this.dispensar(card));
    }

    private dispensar(card: Card): void {
        void this.agir(card, ["decidir", card.codigo, "dispensar"], "Reel tirado da lista. A nota continua no vault.");
    }

    private cardForaDaLista(pai: HTMLElement, card: Card): void {
        const el = pai.createDiv({ cls: "brain-reels-card" });
        const c = card.conteudo;
        this.identificacao(el, card);
        if (c?.oQueDiz) el.createEl("p", { text: c.oQueDiz });
        const linha = (rotulo: string, texto: string): void => {
            const p = el.createEl("p");
            p.createEl("strong", { text: `${rotulo}: ` });
            textoComCodigo(p, texto);
        };
        const categoria = POR_QUE_NAO[c?.porQueNao ?? ""];
        if (c?.motivo) linha(categoria ?? (card.etapa === "guardar" ? "Por que guardei" : "Por que descartei"), c.motivo);
        if (c?.mudariaSe) linha("Viraria aplicar se", c.mudariaSe);
        const ultima = card.conversa.at(-1);
        if (ultima) {
            const troca = el.createDiv({ cls: "brain-reels-troca" });
            troca.createEl("p", { cls: "brain-reels-discreto", text: `Você: ${ultima.argumento}` });
            textoComCodigo(troca.createEl("p"), ultima.resposta);
        }
        const acoes = el.createDiv({ cls: "brain-reels-acoes" });
        const ocupado = this.ocupados.has(card.codigo);
        this.botao(acoes, card, ocupado ? "Aguarde…" : "Discordo", () => this.discordar(card));
        if (card.etapa === "guardar" && c) this.botao(acoes, card, "Implementar mesmo assim", () => this.confirmarGuardado(card));
        this.botao(acoes, card, "Tirar da lista", () => this.dispensar(card));
    }

    private cardCompacto(pai: HTMLElement, card: Card): void {
        const el = pai.createDiv({ cls: "brain-reels-linha" });
        const corpo = el.createDiv({ cls: "brain-reels-linha-corpo" });
        this.titulo(corpo, card);
        if (card.situacao) textoComCodigo(corpo.createEl("p"), card.situacao);
        // Na fila ainda não há o que dispensar: a avaliação vai rodar de qualquer jeito.
        if (card.etapa === "fila") return;
        const tirar = el.createEl("button", {
            cls: "clickable-icon", attr: { type: "button", "aria-label": `Tirar da lista: ${card.titulo}` },
        });
        tirar.disabled = this.ocupados.has(card.codigo);
        setIcon(tirar, "x");
        tirar.addEventListener("click", () => this.dispensar(card));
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
        name: "Abrir Reels",
        callback: () => void abrirViewReels(plugin),
    });
}
