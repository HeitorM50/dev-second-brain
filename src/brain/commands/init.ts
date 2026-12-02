import { initVault } from "../../vault/init.js";
import { brainHome } from "../../vault/paths.js";

export const description = "Inicializa a estrutura do vault central e o repositório git local.";

export async function run(args: string[]): Promise<number> {
    if (args.includes("--help") || args.includes("-h")) {
        process.stdout.write("Uso: brain init\n");
        return 0;
    }

    if (args.length > 0) {
        process.stderr.write(`Argumentos inesperados para "brain init": ${args.join(" ")}\n`);
        return 2;
    }

    initVault();
    process.stdout.write(`Vault pronto em ${brainHome()}\n`);
    return 0;
}
