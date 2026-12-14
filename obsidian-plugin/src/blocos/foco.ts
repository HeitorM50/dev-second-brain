// Bloco ```brain-foco```: o que fazer hoje (com o checklist de cada evento), a semana e o
// que está em aberto. Só LÊ: quem busca agenda, roadmaps e pendências é o motor
// (`brain foco --json`, com cache de 15 min); o plano em si é escrito na agenda.
import { MarkdownRenderChild, setIcon } from "obsidian";
import type BrainPainel from "../main";
import { horario, resumoRoadmap, rotuloDia, dataCurta, type EventoFoco, type Foco } from "./foco-modelo";

// Último foco recebido, para o card aparecer na hora ao reabrir a nota.
let ultimoFoco: Foco | null = null;

function desenharEvento(lista: HTMLElement, ev: EventoFoco, comDetalhes: boolean): void {
    const item = lista.createDiv({ cls: "brain-foco-evento" });
    const linha = item.createDiv({ cls: "brain-foco-evento-linha" });
    linha.createSpan({ cls: "brain-foco-hora", text: horario(ev) });
    linha.createSpan({ cls: "brain-foco-titulo", text: ev.titulo });
    if (!comDetalhes) return;

    if (ev.checklist.length > 0) {
        const ul = item.createEl("ul", { cls: "brain-foco-checklist" });
        for (const c of ev.checklist) {
            const li = ul.createEl("li", { cls: c.feito ? "is-feito" : "" });
            li.createSpan({ cls: "brain-foco-marca", text: c.feito ? "☑" : "☐" });
            li.createSpan({ text: c.texto });
        }
    }
    if (ev.links.length > 0) {
        const links = item.createDiv({ cls: "brain-foco-links" });
        for (const url of ev.links) {
            let rotulo = url;
            try {
                rotulo = new URL(url).hostname.replace(/^www\./, "");
            } catch {
                // URL estranha: mostra como veio
            }
            links.createEl("a", { text: rotulo, href: url, attr: { target: "_blank", rel: "noopener" } });
        }
    }
}

/** Seção recolhível com <details>: "Esta semana" e "Em aberto" começam fechadas. */
function secao(raiz: HTMLElement, titulo: string, aberta: boolean): HTMLElement {
    const det = raiz.createEl("details", { cls: "brain-foco-secao" });
    det.open = aberta;
    det.createEl("summary", { text: titulo });
    return det.createDiv({ cls: "brain-foco-corpo" });
}

function desenhar(raiz: HTMLElement, foco: Foco, atualizar: () => void): void {
    raiz.empty();
    const cabecalho = raiz.createDiv({ cls: "brain-foco-cabecalho" });
    setIcon(cabecalho.createSpan({ cls: "brain-foco-icone" }), "target");
    cabecalho.createEl("h3", { text: `Foco · ${dataCurta(foco.hoje.data)}` });
    const botao = cabecalho.createEl("button", { cls: "brain-foco-atualizar clickable-icon", attr: { "aria-label": "Atualizar" } });
    setIcon(botao, "refresh-cw");
    botao.addEventListener("click", atualizar);

    if (foco.erro !== null) {
        raiz.createDiv({ cls: "brain-foco-aviso", text: `Agenda do cache (${foco.atualizadoEm.slice(11, 16)}): ${foco.erro}` });
    }

    // Hoje: sempre aberto, com checklist e links.
    const hoje = secao(raiz, "Hoje", true);
    if (foco.hoje.eventos.length === 0) hoje.createDiv({ cls: "brain-foco-vazio", text: "Nada na agenda hoje." });
    for (const ev of foco.hoje.eventos) desenharEvento(hoje, ev, true);
    for (const r of foco.aberto.roadmaps) {
        if (r.proximaReuniao === foco.hoje.data && r.feitas < r.total) {
            hoje.createDiv({ cls: "brain-foco-alerta", text: `Reunião hoje · ${resumoRoadmap(r)}` });
        }
    }

    // Esta semana: a Meta (com o checklist dela) e uma linha por dia.
    const semana = secao(raiz, foco.semana.meta !== null ? `Esta semana · ${foco.semana.meta.titulo}` : "Esta semana", false);
    if (foco.semana.meta !== null && foco.semana.meta.checklist.length > 0) {
        desenharEvento(semana, { ...foco.semana.meta, titulo: "Metas da semana" }, true);
    }
    for (const dia of foco.semana.dias) {
        if (dia.eventos.length === 0) continue;
        const bloco = semana.createDiv({ cls: "brain-foco-dia" });
        bloco.createDiv({ cls: "brain-foco-dia-rotulo", text: rotuloDia(dia.data, foco.hoje.data) });
        for (const ev of dia.eventos) desenharEvento(bloco, ev, false);
    }

    // Em aberto: roadmaps (o que falta) e pendências que vencem em 7 dias.
    const total = foco.aberto.roadmaps.reduce((n, r) => n + (r.total - r.feitas), 0) + foco.aberto.pendencias.length;
    const aberto = secao(raiz, `Em aberto · ${total}`, false);
    for (const r of foco.aberto.roadmaps) {
        const bloco = aberto.createDiv({ cls: "brain-foco-roadmap" });
        bloco.createDiv({ cls: "brain-foco-dia-rotulo", text: resumoRoadmap(r) });
        const ul = bloco.createEl("ul", { cls: "brain-foco-checklist" });
        for (const t of r.faltam) ul.createEl("li").createSpan({ text: `☐ ${t}` });
    }
    if (foco.aberto.pendencias.length > 0) {
        const bloco = aberto.createDiv({ cls: "brain-foco-roadmap" });
        bloco.createDiv({ cls: "brain-foco-dia-rotulo", text: "Pendências com prazo" });
        const ul = bloco.createEl("ul", { cls: "brain-foco-checklist" });
        for (const p of foco.aberto.pendencias) {
            ul.createEl("li").createSpan({ text: `${dataCurta(p.prazo)}${p.hora ? ` ${p.hora}` : ""} · ${p.texto}` });
        }
    }
    if (total === 0) aberto.createDiv({ cls: "brain-foco-vazio", text: "Nada em aberto." });
}

export function registrarFoco(plugin: BrainPainel): void {
    plugin.registerMarkdownCodeBlockProcessor("brain-foco", (_source, el, contexto) => {
        const raiz = el.createDiv({ cls: "brain-foco" });
        const componente = new MarkdownRenderChild(el);
        contexto.addChild(componente);

        let buscando = false;
        const buscar = async (forcar: boolean): Promise<void> => {
            if (buscando) return;
            buscando = true;
            raiz.addClass("is-carregando");
            try {
                const foco = await plugin.brainJson<Foco>(["foco", "--json", ...(forcar ? ["--atualizar"] : [])], { timeoutMs: 120_000 });
                ultimoFoco = foco;
                desenhar(raiz, foco, () => void buscar(true));
            } catch (erro) {
                const msg = erro instanceof Error ? erro.message : String(erro);
                if (ultimoFoco === null) raiz.setText(`Não foi possível carregar o foco: ${msg}`);
            } finally {
                buscando = false;
                raiz.removeClass("is-carregando");
            }
        };

        // Mostra o último foco na hora; o motor responde do cache (15 min) ou busca de novo.
        if (ultimoFoco !== null) desenhar(raiz, ultimoFoco, () => void buscar(true));
        else raiz.createDiv({ cls: "brain-foco-vazio", text: "Carregando o foco…" });
        void buscar(false);
    });
}
