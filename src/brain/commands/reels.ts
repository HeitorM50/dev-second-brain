// A automação da caixa precisa continuar mesmo quando o Instagram falha.
// Avisos por arquivo ficam na Saúde e só falhas do lote saem com erro.
import { recordHealth } from "../../health.js";
import { importarReels } from "../../vault/reels.js";

export const description = "Importa Reels do brain-inbox e tenta recuperar legendas pendentes.";

export async function run(args: string[]): Promise<number> {
    const uso = "Uso: brain reels importar\n";
    if (args.length === 0 || args.includes("--help") || args.includes("-h")) {
        process.stdout.write(uso);
        return 0;
    }
    if (args[0] !== "importar" || args.length !== 1) {
        process.stderr.write(uso);
        return 2;
    }
    try {
        const { resumo, avisos, ignorados } = importarReels();
        for (const aviso of avisos) {
            process.stderr.write(`Aviso: ${aviso}\n`);
        }
        for (const ignorado of ignorados) {
            process.stderr.write(`Ignorado: ${ignorado}\n`);
        }
        process.stdout.write(`Reels: ${resumo}\n`);
        return 0;
    } catch (erro) {
        recordHealth("reels", false, String(erro));
        throw erro;
    }
}
