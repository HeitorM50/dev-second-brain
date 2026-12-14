import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { commitVault, ensureVaultRepo } from "./git.js";
import { brainHome, internalDir, projectsDir } from "./paths.js";

const INITIAL_FILES: Record<string, string> = {
    "Início.md": [
        // `cssclasses: painel` liga o snippet CSS de cards só nesta nota (ver docs/guias/obsidian.md).
        "---",
        "cssclasses:",
        "  - painel",
        "---",
        "# Início",
        "",
        "> Painel do centro de trabalho. Seções automáticas serão geradas pelo motor `brain`.",
        "",
        // Card do plugin brain-painel (só desktop): hoje, semana e o que está em aberto.
        "```brain-foco",
        "```",
        "",
    ].join("\n"),
    "caixa.md": "# Caixa de entrada\n\n",
    "pendencias.md": "# Pendências\n\n",
    "revisao-pendente.md": "# Revisão pendente\n\n",
};

/**
 * Inicializa a estrutura do vault de forma idempotente:
 * cria `Início.md`, `caixa.md`, `pendencias.md`, `revisao-pendente.md`, `projetos/`, `.brain/`
 * e inicializa o repositório git local.
 */
export function initVault(): void {
    const home = brainHome();
    mkdirSync(home, { recursive: true });
    mkdirSync(projectsDir(), { recursive: true });
    mkdirSync(internalDir(), { recursive: true });

    for (const [filename, content] of Object.entries(INITIAL_FILES)) {
        const filePath = join(home, filename);
        if (!existsSync(filePath)) {
            writeFileSync(filePath, content, "utf-8");
        }
    }

    ensureVaultRepo();
    commitVault("vault: inicializa estrutura");
}
