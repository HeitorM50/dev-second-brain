import { Notice } from "obsidian";
import type BrainPainel from "../main";
import { TIPO_VIEW_TODO } from "./todo";
import { TIPO_VIEW_AGENDA } from "./agenda";

const TIPO_EXPLORADOR = "file-explorer";
const TIPO_GRAFO = "graph";

/**
 * Monta o layout padrão do painel de trabalho:
 * - Lateral direita: To-do em cima, Agenda embaixo.
 * - Lateral esquerda: visão de grafo embaixo do explorador de arquivos.
 */
async function montarLayout(plugin: BrainPainel): Promise<void> {
    const { workspace } = plugin.app;

    try {
        // Remove instâncias anteriores das views controladas pelo comando para evitar duplicatas.
        workspace.detachLeavesOfType(TIPO_VIEW_TODO);
        workspace.detachLeavesOfType(TIPO_VIEW_AGENDA);
        workspace.detachLeavesOfType(TIPO_GRAFO);

        // Lateral direita: To-do em cima e Agenda logo abaixo dele (split horizontal).
        const folhaTodo = workspace.getRightLeaf(false);
        if (folhaTodo) {
            await folhaTodo.setViewState({ type: TIPO_VIEW_TODO, active: true });
            const folhaAgenda = workspace.createLeafBySplit(folhaTodo, "horizontal");
            await folhaAgenda.setViewState({ type: TIPO_VIEW_AGENDA, active: true });
            await workspace.revealLeaf(folhaTodo);
        }

        // Lateral esquerda: grafo embaixo do explorador de arquivos.
        const folhaExplorador = workspace.getLeavesOfType(TIPO_EXPLORADOR)[0];
        const folhaGrafo = folhaExplorador
            ? workspace.createLeafBySplit(folhaExplorador, "horizontal")
            : workspace.getLeftLeaf(true);

        if (folhaGrafo) {
            await folhaGrafo.setViewState({ type: TIPO_GRAFO, active: true });
            await workspace.revealLeaf(folhaGrafo);
        }

        new Notice("Layout do painel montado.");
    } catch (erro) {
        const motivo = erro instanceof Error ? erro.message : String(erro);
        new Notice(`Não consegui montar o layout: ${motivo}`);
    }
}

export function registrarLayout(plugin: BrainPainel): void {
    // Primeira carga do plugin: monta o layout sozinho, uma vez só. Depois disso o usuário
    // pode rearranjar à vontade, e o comando abaixo remonta quando ele quiser.
    plugin.app.workspace.onLayoutReady(() => {
        if (plugin.config.layoutMontado || plugin.app.workspace.getLeavesOfType(TIPO_VIEW_TODO).length > 0) return;
        void montarLayout(plugin).then(async () => {
            plugin.config.layoutMontado = true;
            await plugin.salvarConfig();
        });
    });

    plugin.addCommand({
        id: "montar-layout",
        name: "Montar layout",
        callback: () => {
            plugin.app.workspace.onLayoutReady(() => {
                void montarLayout(plugin);
            });
        },
    });
}
