// A automação da caixa precisa continuar mesmo quando o Instagram ou o Gemini
// falham. Avisos por arquivo ficam na Saúde e só falhas do lote saem com erro.
import { recordHealth } from "../../health.js";
import { analisarReels } from "../../vault/reels-analise.js";
import { importarReels } from "../../vault/reels.js";

export const description = "Importa Reels do brain-inbox, recupera legendas e analisa vídeos com o Gemini.";

export async function run(args: string[]): Promise<number> {
    const uso = "Uso: brain reels importar\n     brain reels analisar [--max N] (padrão: 2)\n";
    if (args.length === 0 || args.includes("--help") || args.includes("-h")) {
        process.stdout.write(uso);
        return 0;
    }
    const analisar = args[0] === "analisar";
    const max = args.length === 1 ? 2 : Number(args[2]);
    const comMax = analisar && args.length === 3 && args[1] === "--max"
        && /^[1-9]\d*$/.test(args[2]!) && Number.isSafeInteger(max);
    if (!comMax && (args.length !== 1 || (!analisar && args[0] !== "importar"))) {
        process.stderr.write(uso);
        return 2;
    }
    try {
        const { resumo, avisos, ignorados } = analisar ? await analisarReels(max) : importarReels();
        for (const aviso of avisos) {
            process.stderr.write(`Aviso: ${aviso}\n`);
        }
        for (const ignorado of ignorados) {
            process.stderr.write(`Ignorado: ${ignorado}\n`);
        }
        process.stdout.write(`Reels: ${resumo}\n`);
        return 0;
    } catch (erro) {
        recordHealth(analisar ? "reels-analise" : "reels", false, String(erro));
        throw erro;
    }
}
