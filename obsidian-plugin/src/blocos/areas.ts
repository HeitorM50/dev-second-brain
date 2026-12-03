import { MarkdownRenderChild, MarkdownRenderer, setIcon } from "obsidian";
import type BrainPainel from "../main";
import { interpretarAreas } from "./areas-modelo";

export function registrarAreas(plugin: BrainPainel): void {
    plugin.registerMarkdownCodeBlockProcessor("brain-areas", async (source, el, contexto) => {
        const areas = interpretarAreas(source);
        const grade = el.createDiv({ cls: "brain-areas" });
        const componente = new MarkdownRenderChild(el);
        contexto.addChild(componente);
        for (const [indice, area] of areas.entries()) {
            const card = grade.createDiv({ cls: "brain-areas-card" });
            const cabecalho = card.createDiv({ cls: "brain-areas-cabecalho" });
            const icone = /^[a-z0-9-]+$/i.test(area.icone) ? area.icone : "folder";
            setIcon(cabecalho, icone);
            cabecalho.createEl("h3", { cls: "brain-areas-titulo", text: area.titulo });
            card.setAttribute("data-area-cor", String(indice % 4));

            const links = card.createDiv({ cls: "brain-areas-links" });
            if (!area.markdown) continue;
            try {
                await MarkdownRenderer.render(plugin.app, area.markdown, links, contexto.sourcePath, componente);
            } catch (erro) {
                const mensagem = erro instanceof Error ? erro.message : String(erro);
                links.createEl("p", { cls: "brain-areas-erro", text: `Não foi possível renderizar os links: ${mensagem}` });
            }
        }
    });
}
