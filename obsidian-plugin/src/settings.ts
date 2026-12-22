import { App, PluginSettingTab, Setting } from "obsidian";
import { homedir } from "node:os";
import { join } from "node:path";
import type BrainPainel from "./main";

/** Configurações do plugin. Caminhos absolutos: o Obsidian aberto pelo desktop não tem o PATH do terminal (D3). */
export type ConfigPainel = {
    brainBin: string;
    ghBin: string;
    orcaBin: string;
    /** Pasta com os estados das Runs do /orquestrar. */
    runsDir: string;
    /** Marca que o layout já foi montado uma vez sozinho (não fica nas configurações visíveis). */
    layoutMontado: boolean;
    /** A lateral direita já trocou a Agenda pelos Reels, com a view conferida (migração de 2026-12-22). */
    layoutReelsConferido: boolean;
    /** Itens da fila escondidos pelo Heitor ("dono/repo#12"). Só local: não mexe no GitHub. */
    filaOcultos: string[];
    /** Repositórios inteiros escondidos da fila ("dono/repo"), como projetos mortos. */
    filaReposOcultos: string[];
};

export const CONFIG_PADRAO: ConfigPainel = {
    brainBin: join(homedir(), ".local/bin/brain"),
    ghBin: "/usr/bin/gh",
    orcaBin: join(homedir(), ".local/bin/orca-ide"),
    runsDir: join(homedir(), ".local/share/orquestrate/runs"),
    layoutMontado: false,
    layoutReelsConferido: false,
    filaOcultos: [],
    filaReposOcultos: [],
};

const CAMPOS: Array<[Exclude<keyof ConfigPainel, "layoutMontado" | "layoutReelsConferido" | "filaOcultos" | "filaReposOcultos">, string, string]> = [
    ["brainBin", "Comando brain", "Caminho do CLI do segundo cérebro."],
    ["ghBin", "Comando gh", "Caminho do GitHub CLI."],
    ["orcaBin", "Comando do Orca", "Caminho do orca-ide (funciona fora dos terminais do Orca)."],
    ["runsDir", "Pasta das Runs", "Onde o /orquestrar grava o estado de cada Run."],
];

export class AbaConfig extends PluginSettingTab {
    constructor(app: App, private readonly plugin: BrainPainel) {
        super(app, plugin);
    }

    display(): void {
        const { containerEl } = this;
        containerEl.empty();
        for (const [chave, nome, desc] of CAMPOS) {
            new Setting(containerEl)
                .setName(nome)
                .setDesc(desc)
                .addText((t) =>
                    t.setValue(this.plugin.config[chave]).onChange(async (v) => {
                        this.plugin.config[chave] = v.trim();
                        await this.plugin.salvarConfig();
                    }),
                );
        }
    }
}
