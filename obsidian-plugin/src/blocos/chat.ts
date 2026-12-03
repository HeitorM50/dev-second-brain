// Bloco ```brain-chat```: card do Coordenador (D4/D5). Um agente Claude vive num terminal do
// Orca, um por projeto; o card manda o objetivo, mostra o estado dele e a Run como dado.
// A lógica que não precisa do Obsidian está em src/orca/ (testada no Node); aqui só a tela.
import { App, MarkdownRenderChild, Modal, Notice, Setting } from "obsidian";
import type BrainPainel from "../main";
import { coletarRetrato, Compartilhador } from "../orca/atualizacao";
import { comandos, interpretarProjetos, promptInicial, tituloCoordenador, type Projeto } from "../orca/chat-modelo";
import { decisoesPendentes, FASES, indiceFase, lerRuns, ROTULO_FASE, ultimosEventos, type RunEstado } from "../orca/runs";
import {
    acharHandle,
    interpretarLeitura,
    interpretarTerminais,
    ultimasLinhas,
    type EstadoCoordenador,
    type TerminalOrca,
} from "../orca/terminal";

const INTERVALO_MS = 15_000;
const LINHAS_RESPOSTA = 60;
const CHAVE_PROJETO = "brain-painel:chat:projeto";

const ROTULO_ESTADO: Record<EstadoCoordenador, string> = {
    parado: "parado",
    trabalhando: "trabalhando",
    ocioso: "ocioso",
    esperando: "esperando você",
};

export function registrarChat(plugin: BrainPainel): void {
    plugin.registerMarkdownCodeBlockProcessor("brain-chat", (_fonte, el, ctx) => {
        // O filho amarra o ciclo de vida ao da nota: quando ela fecha, o intervalo para.
        ctx.addChild(new CardChat(plugin, el));
    });
}

/** Modal de confirmação simples; resolve true só se o usuário clicar no botão de ação. */
function confirmar(app: App, titulo: string, texto: string, rotulo: string): Promise<boolean> {
    return new Promise((resolve) => {
        const modal = new Modal(app);
        let resposta = false;
        modal.titleEl.setText(titulo);
        modal.contentEl.createEl("p", { text: texto });
        new Setting(modal.contentEl)
            .addButton((b) => b.setButtonText("Cancelar").onClick(() => modal.close()))
            .addButton((b) =>
                b.setButtonText(rotulo).setCta().onClick(() => {
                    resposta = true;
                    modal.close();
                }),
            );
        modal.onClose = () => resolve(resposta);
        modal.open();
    });
}

function mensagemErro(e: unknown): string {
    return e instanceof Error ? e.message : String(e);
}

class CardChat extends MarkdownRenderChild {
    private projetos: Projeto[] = [];
    private projeto: Projeto | null = null;
    private terminal: TerminalOrca | null = null;
    private estado: EstadoCoordenador = "parado";
    private run: RunEstado | null = null;
    /** null = ainda não sei; só vale para o projeto atual. */
    private repoOk: boolean | null = null;
    private verResposta = false;
    private enviando = false;
    private readonly coleta = new Compartilhador<void>();
    /** Mensagem da última ação (enviar, abrir...) e erro de comunicação com o Orca: ficam separados para a atualização automática não apagar um erro de envio. */
    private msgAcao = "";
    private erroOrca = "";

    private seletor!: HTMLSelectElement;
    private selo!: HTMLElement;
    private caixaRun!: HTMLElement;
    private aviso!: HTMLElement;
    private entrada!: HTMLTextAreaElement;
    private btnEnviar!: HTMLButtonElement;
    private btnResposta!: HTMLButtonElement;
    private btnNova!: HTMLButtonElement;
    private btnAbrir!: HTMLButtonElement;
    private saida!: HTMLElement;

    constructor(private readonly plugin: BrainPainel, el: HTMLElement) {
        super(el);
    }

    onload(): void {
        this.montar();
        // Atualiza só com terminal vivo e card visível; ao fechar a nota o Obsidian limpa o intervalo.
        this.registerInterval(
            window.setInterval(() => {
                if (this.terminal !== null && this.containerEl.isShown()) void this.atualizar();
            }, INTERVALO_MS),
        );
        void this.carregarProjetos();
    }

    // ---------- tela ----------

    private montar(): void {
        const raiz = this.containerEl;
        raiz.empty();
        raiz.addClass("brain-chat");

        const topo = raiz.createDiv({ cls: "brain-chat__topo" });
        topo.createEl("strong", { text: "Coordenador" });
        this.seletor = topo.createEl("select", { cls: "dropdown brain-chat__projeto" });
        this.seletor.addEventListener("change", () => {
            this.projeto = this.projetos.find((p) => p.slug === this.seletor.value) ?? null;
            try {
                window.localStorage.setItem(CHAVE_PROJETO, this.seletor.value);
            } catch {
                // sem armazenamento: só não lembra a escolha
            }
            this.trocouProjeto();
        });
        this.selo = topo.createSpan({ cls: "brain-chat__estado" });

        this.caixaRun = raiz.createDiv({ cls: "brain-chat__run" });

        this.entrada = raiz.createEl("textarea", {
            cls: "brain-chat__entrada",
            attr: { rows: "3", placeholder: "Descreva o objetivo para o Coordenador…" },
        });
        // Ctrl/Cmd+Enter envia, como em chats; Enter sozinho quebra linha.
        this.entrada.addEventListener("keydown", (ev) => {
            if (ev.key === "Enter" && (ev.ctrlKey || ev.metaKey)) {
                ev.preventDefault();
                void this.enviar();
            }
        });

        const botoes = raiz.createDiv({ cls: "brain-chat__botoes" });
        this.btnEnviar = botoes.createEl("button", { text: "Enviar", cls: "mod-cta" });
        this.btnResposta = botoes.createEl("button", { text: "Ver resposta" });
        this.btnNova = botoes.createEl("button", { text: "Nova conversa" });
        this.btnAbrir = botoes.createEl("button", { text: "Abrir no Orca" });
        this.btnEnviar.addEventListener("click", () => void this.enviar());
        this.btnResposta.addEventListener("click", () => void this.alternarResposta());
        this.btnNova.addEventListener("click", () => void this.novaConversa());
        this.btnAbrir.addEventListener("click", () => void this.abrirNoOrca());

        this.aviso = raiz.createDiv({ cls: "brain-chat__aviso" });
        this.saida = raiz.createEl("pre", { cls: "brain-chat__saida" });
        this.saida.hide();
        this.desenhar();
    }

    /** Redesenha o que depende do estado; a caixa de texto fica intocada para não perder o que o usuário digita. */
    private desenhar(): void {
        const raiz = this.containerEl;
        raiz.toggleClass("brain-chat--espera", this.estado === "esperando");
        this.selo.setText(ROTULO_ESTADO[this.estado]);
        this.selo.className = `brain-chat__estado brain-chat__estado--${this.estado}`;

        const vivo = this.terminal !== null;
        const podeEnviar = !this.enviando && this.projeto !== null && this.repoOk === true;
        this.btnEnviar.disabled = !podeEnviar;
        this.btnNova.disabled = this.enviando || !vivo;
        this.btnResposta.disabled = !vivo;
        this.btnAbrir.disabled = !vivo;
        // Pedindo permissão, o botão que importa é o de abrir o terminal.
        this.btnAbrir.toggleClass("mod-cta", this.estado === "esperando");
        this.btnAbrir.toggleClass("brain-chat__abrir--evidencia", this.estado === "esperando");
        this.btnResposta.setText(this.verResposta ? "Ocultar resposta" : "Ver resposta");

        const semRepo = this.projeto !== null && this.repoOk === false ? `O repo ${this.projeto.repo} não está no Orca. Adicione-o lá para usar o Coordenador.` : "";
        this.aviso.setText(this.erroOrca || semRepo || this.msgAcao);
        this.desenharRun();
    }

    private desenharRun(): void {
        const caixa = this.caixaRun;
        caixa.empty();
        if (this.projeto === null) return;
        const run = this.run;
        if (run === null) {
            caixa.createDiv({ cls: "brain-chat__vazio", text: "Sem Run ativa neste projeto." });
            return;
        }
        // Tudo da Run entra por `text`/setText (nunca innerHTML): o conteúdo vem de arquivo.
        caixa.createDiv({ cls: "brain-chat__run-titulo", text: run.titulo });

        const trilha = caixa.createDiv({ cls: "brain-chat__trilha" });
        const atual = indiceFase(run.fase);
        FASES.forEach((fase, i) => {
            const cls = ["brain-chat__fase"];
            if (i === atual) cls.push("is-atual");
            else if (i < atual) cls.push("is-feita");
            trilha.createSpan({ cls: cls.join(" "), text: ROTULO_FASE[fase] });
        });

        if (run.resumo) caixa.createDiv({ cls: "brain-chat__resumo", text: run.resumo });
        const pendentes = decisoesPendentes(run);
        if (pendentes > 0) {
            caixa.createDiv({
                cls: "brain-chat__pendentes",
                text: pendentes === 1 ? "1 decisão precisa de você" : `${pendentes} decisões precisam de você`,
            });
        }
        const eventos = ultimosEventos(run, 3);
        if (eventos.length > 0) {
            const ul = caixa.createEl("ul", { cls: "brain-chat__eventos" });
            for (const e of eventos) ul.createEl("li", { text: e.texto });
        }
    }

    private avisar(texto: string): void {
        this.msgAcao = texto;
        this.desenhar();
    }

    // ---------- dados ----------

    private async carregarProjetos(): Promise<void> {
        try {
            this.projetos = interpretarProjetos(await this.plugin.brainJson<unknown>(["projetos", "--json"]));
        } catch (e) {
            this.avisar(`Não consegui listar os projetos: ${mensagemErro(e)}`);
            return;
        }
        this.seletor.empty();
        for (const p of this.projetos) this.seletor.createEl("option", { text: p.nome, value: p.slug });
        let lembrado = "";
        try {
            lembrado = window.localStorage.getItem(CHAVE_PROJETO) ?? "";
        } catch {
            // sem armazenamento
        }
        this.projeto = this.projetos.find((p) => p.slug === lembrado) ?? this.projetos[0] ?? null;
        if (this.projeto === null) {
            this.avisar("Nenhum projeto com repo configurado.");
            return;
        }
        this.seletor.value = this.projeto.slug;
        this.trocouProjeto();
    }

    private trocouProjeto(): void {
        this.terminal = null;
        this.estado = "parado";
        this.run = null;
        this.repoOk = null;
        this.verResposta = false;
        this.saida.hide();
        this.msgAcao = "";
        this.erroOrca = "";
        this.desenhar();
        void this.atualizar();
    }

    /** Atualiza o card. Duas chamadas só dividem a coleta se forem do mesmo projeto. */
    private atualizar(): Promise<void> {
        const projeto = this.projeto;
        if (projeto === null) return Promise.resolve();
        return this.coleta.executar(projeto.slug, async () => {
            // A coleta só lê (variáveis locais); o estado do card só muda se o projeto continua o mesmo.
            const r = await coletarRetrato(
                projeto,
                this.repoOk,
                { orca: (args) => this.plugin.orca(args), lerRuns: () => lerRuns(this.plugin.config.runsDir) },
                LINHAS_RESPOSTA,
            );
            if (this.projeto !== projeto) return;
            this.repoOk = r.repoOk;
            this.terminal = r.terminal;
            this.estado = r.estado;
            this.run = r.run;
            this.erroOrca = r.erro;
            if (this.verResposta && r.resposta !== null) this.saida.setText(r.resposta);
            this.desenhar();
        });
    }

    private async lerTerminal(handle: string, limite: number): Promise<{ texto: string; rodando: boolean } | null> {
        const r = await this.plugin.orca(comandos.lerTela(handle, limite));
        if (r.codigo !== 0) return null;
        return interpretarLeitura(JSON.parse(r.stdout));
    }

    // ---------- ações ----------

    private async enviar(): Promise<void> {
        const projeto = this.projeto;
        const texto = this.entrada.value.trim();
        if (projeto === null || texto === "" || this.enviando) return;
        // Trava já aqui: o botão só volta depois que o `send` (ou o launch) responder.
        this.enviando = true;
        this.msgAcao = "";
        this.desenhar();
        try {
            await this.atualizar();
            // Trocou de projeto durante a atualização: o estado do card já é de outro, não envia nada.
            if (this.projeto !== projeto) return;
            if (this.terminal !== null && this.terminal.title.trim() !== tituloCoordenador(projeto.slug)) {
                throw new Error("o terminal encontrado não é o Coordenador deste projeto");
            }
            if (this.terminal === null) {
                if (this.repoOk !== true) return;
                const ok = await confirmar(this.app(), "Iniciar o Coordenador", `Iniciar o Coordenador em ${projeto.repo}?`, "Iniciar");
                if (!ok || this.projeto !== projeto) return;
                await this.iniciar(projeto, texto);
            } else {
                // `texto` vai como argumento do execFile (D3), nunca por shell.
                const r = await this.plugin.orca(comandos.enviar(this.terminal.handle, texto));
                if (r.codigo !== 0) throw new Error(r.stderr.trim() || r.stdout.trim() || "orca terminal send falhou");
            }
            this.entrada.value = "";
        } catch (e) {
            this.avisar(`Não consegui enviar: ${mensagemErro(e)}`);
        } finally {
            this.enviando = false;
            void this.atualizar();
        }
    }

    /** Lança o Claude no repo com o prompt do Coordenador (+ o primeiro objetivo) e renomeia o terminal. */
    private async iniciar(projeto: Projeto, objetivo: string): Promise<void> {
        const antes = new Set(await this.handlesAtuais());
        const r = await this.plugin.orca(comandos.lancar(projeto.repo, promptInicial(projeto.nome, objetivo)), { timeoutMs: 60_000 });
        if (r.codigo !== 0) throw new Error(r.stderr.trim() || r.stdout.trim() || "orca agent launch falhou");

        let handle: string | null = null;
        try {
            handle = acharHandle(JSON.parse(r.stdout));
        } catch {
            // resposta fora do formato esperado: cai no plano B abaixo
        }
        // Plano B: o terminal novo é o que não existia antes e está no worktree do repo.
        const repo = projeto.repo.replace(/\/+$/, "");
        for (let i = 0; handle === null && i < 5; i++) {
            await new Promise((ok) => window.setTimeout(ok, 1000));
            const novo = await this.terminaisAtuais();
            handle = novo.find((t) => !antes.has(t.handle) && t.worktreePath.replace(/\/+$/, "") === repo)?.handle ?? null;
        }
        const titulo = tituloCoordenador(projeto.slug);
        if (handle === null) {
            this.avisar(`O Claude subiu, mas não achei o terminal para renomeá-lo. Renomeie a aba para "${titulo}".`);
            return;
        }
        const nome = await this.plugin.orca(comandos.renomear(handle, titulo));
        if (nome.codigo !== 0) this.avisar(`Renomeie a aba para "${titulo}" (o rename falhou).`);
        new Notice("Coordenador iniciado.");
    }

    private async terminaisAtuais(): Promise<TerminalOrca[]> {
        const r = await this.plugin.orca(comandos.listar());
        return r.codigo === 0 ? interpretarTerminais(JSON.parse(r.stdout)) : [];
    }

    private async handlesAtuais(): Promise<string[]> {
        return (await this.terminaisAtuais()).map((t) => t.handle);
    }

    private async alternarResposta(): Promise<void> {
        this.verResposta = !this.verResposta;
        if (!this.verResposta) {
            this.saida.hide();
            this.desenhar();
            return;
        }
        this.saida.show();
        this.saida.setText("Lendo o terminal…");
        this.desenhar();
        if (this.terminal === null) return;
        try {
            const leitura = await this.lerTerminal(this.terminal.handle, 200);
            // Sem ANSI: a tela já vem renderizada, mas tirarAnsi no ultimasLinhas garante.
            this.saida.setText(leitura === null ? "(não consegui ler o terminal)" : ultimasLinhas(leitura.texto, LINHAS_RESPOSTA));
        } catch (e) {
            this.saida.setText(`(erro ao ler: ${mensagemErro(e)})`);
        }
    }

    private async novaConversa(): Promise<void> {
        if (this.terminal === null) return;
        const ok = await confirmar(this.app(), "Nova conversa", "Mandar /clear ao Coordenador? O contexto da conversa atual será apagado.", "Limpar");
        if (!ok) return;
        const r = await this.plugin.orca(comandos.enviar(this.terminal.handle, "/clear"));
        if (r.codigo !== 0) this.avisar(`Não consegui limpar: ${r.stderr.trim() || "orca terminal send falhou"}`);
        void this.atualizar();
    }

    private async abrirNoOrca(): Promise<void> {
        if (this.terminal === null) return;
        const r = await this.plugin.orca(comandos.focar(this.terminal.handle));
        if (r.codigo !== 0) this.avisar(`Não consegui abrir no Orca: ${r.stderr.trim() || "orca terminal switch falhou"}`);
    }

    private app(): App {
        return this.plugin.app;
    }
}
