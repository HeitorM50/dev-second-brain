import { Notice } from "obsidian";
import type BrainPainel from "../main";
import { TIPO_VIEW_TODO } from "./todo";
import { TIPO_VIEW_AGENDA } from "./agenda";
import { TIPO_VIEW_REELS } from "./reels";

const TIPO_EXPLORADOR = "file-explorer";
const TIPO_GRAFO = "graph";
// Aba do plugin "Calendar" (já desativado): sobrava vazia na lateral.
const TIPO_CALENDARIO = "calendar";

/**
 * Monta o layout padrão do painel de trabalho:
 * - Lateral direita: To-do em cima, propostas dos Reels embaixo. A Agenda saiu do
 *   layout fixo para liberar espaço; ela continua no comando "Abrir agenda".
 * - Lateral esquerda: visão de grafo embaixo do explorador de arquivos.
 */
async function montarLayout(plugin: BrainPainel): Promise<void> {
    const { workspace } = plugin.app;

    try {
        // Remove instâncias anteriores das views controladas pelo comando para evitar duplicatas.
        workspace.detachLeavesOfType(TIPO_VIEW_TODO);
        workspace.detachLeavesOfType(TIPO_VIEW_AGENDA);
        workspace.detachLeavesOfType(TIPO_VIEW_REELS);
        workspace.detachLeavesOfType(TIPO_CALENDARIO);
        workspace.detachLeavesOfType(TIPO_GRAFO);

        // Lateral direita: To-do em cima e Reels logo abaixo dele (split horizontal).
        const folhaTodo = workspace.getRightLeaf(false);
        if (folhaTodo) {
            await folhaTodo.setViewState({ type: TIPO_VIEW_TODO, active: true });
            const folhaReels = workspace.createLeafBySplit(folhaTodo, "horizontal");
            await folhaReels.setViewState({ type: TIPO_VIEW_REELS, active: true });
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

/**
 * Migração única para quem já tinha o layout montado: a folha da Agenda vira a dos
 * Reels (mesmo lugar e tamanho) e a aba órfã do Calendar é fechada. Sem Agenda aberta,
 * os Reels entram embaixo do To-do.
 */
async function trocarAgendaPorReels(plugin: BrainPainel): Promise<void> {
    const { workspace } = plugin.app;
    workspace.detachLeavesOfType(TIPO_CALENDARIO);
    if (workspace.getLeavesOfType(TIPO_VIEW_REELS).length === 0) {
        const [folhaAgenda, ...outras] = workspace.getLeavesOfType(TIPO_VIEW_AGENDA);
        for (const folha of outras) folha.detach();
        const folhaTodo = workspace.getLeavesOfType(TIPO_VIEW_TODO)[0];
        const destino = folhaAgenda
            ?? (folhaTodo ? workspace.createLeafBySplit(folhaTodo, "horizontal") : workspace.getRightLeaf(true));
        await destino?.setViewState({ type: TIPO_VIEW_REELS, active: true });
    }
    plugin.config.layoutReels = true;
    await plugin.salvarConfig();
}

export function registrarLayout(plugin: BrainPainel): void {
    plugin.app.workspace.onLayoutReady(() => {
        if (plugin.config.layoutMontado && !plugin.config.layoutReels) void trocarAgendaPorReels(plugin);
    });

    // Primeira carga do plugin: monta o layout sozinho, uma vez só. Depois disso o usuário
    // pode rearranjar à vontade, e o comando abaixo remonta quando ele quiser.
    plugin.app.workspace.onLayoutReady(() => {
        if (plugin.config.layoutMontado || plugin.app.workspace.getLeavesOfType(TIPO_VIEW_TODO).length > 0) return;
        void montarLayout(plugin).then(async () => {
            plugin.config.layoutMontado = true;
            plugin.config.layoutReels = true;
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
