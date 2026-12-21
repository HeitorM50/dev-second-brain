// Ponto de entrada do plugin. Cada peça mora no próprio arquivo e se registra aqui,
// para que partes diferentes possam ser construídas sem editar este arquivo.
import { Plugin } from "obsidian";
import { homedir } from "node:os";
import { join } from "node:path";
import { AbaConfig, CONFIG_PADRAO, type ConfigPainel } from "./settings";
import { rodar, rodarJson, type OpcoesCli, type ResultadoCli } from "./cli";
import { registrarTodo } from "./views/todo";
import { registrarAgenda } from "./views/agenda";
import { registrarReels } from "./views/reels";
import { registrarLayout } from "./views/layout";
import { registrarFila } from "./blocos/fila";
import { registrarAreas } from "./blocos/areas";
import { registrarChat } from "./blocos/chat";
import { registrarFoco } from "./blocos/foco";

export default class BrainPainel extends Plugin {
    config: ConfigPainel = { ...CONFIG_PADRAO };

    async onload(): Promise<void> {
        this.config = { ...CONFIG_PADRAO, ...((await this.loadData()) as Partial<ConfigPainel> | null) };
        this.addSettingTab(new AbaConfig(this.app, this));

        registrarTodo(this);
        registrarAgenda(this);
        registrarReels(this);
        registrarLayout(this);
        registrarFila(this);
        registrarAreas(this);
        registrarChat(this);
        registrarFoco(this);
    }

    async salvarConfig(): Promise<void> {
        await this.saveData(this.config);
    }

    /** Pasta do vault no disco (o BRAIN_HOME do motor). */
    pastaVault(): string {
        const adapter = this.app.vault.adapter as { getBasePath?: () => string };
        return adapter.getBasePath?.() ?? join(homedir(), "second-brain");
    }

    /** Roda o CLI `brain` com BRAIN_HOME apontando para este vault. */
    brain(args: string[], opcoes: OpcoesCli = {}): Promise<ResultadoCli> {
        return rodar(this.config.brainBin, args, { ...opcoes, env: { ...process.env, BRAIN_HOME: this.pastaVault(), ...opcoes.env } });
    }

    brainJson<T>(args: string[], opcoes: OpcoesCli = {}): Promise<T> {
        return rodarJson<T>(this.config.brainBin, args, { ...opcoes, env: { ...process.env, BRAIN_HOME: this.pastaVault(), ...opcoes.env } });
    }

    gh(args: string[], opcoes: OpcoesCli = {}): Promise<ResultadoCli> {
        return rodar(this.config.ghBin, args, opcoes);
    }

    orca(args: string[], opcoes: OpcoesCli = {}): Promise<ResultadoCli> {
        return rodar(this.config.orcaBin, args, opcoes);
    }
}
