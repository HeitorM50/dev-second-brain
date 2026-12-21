// A automação da caixa precisa continuar mesmo quando os serviços externos
// falham. Avisos por arquivo ficam na Saúde e só falhas do lote saem com erro.
import { recordHealth } from "../../health.js";
import { analisarReels } from "../../vault/reels-analise.js";
import { avaliarReels } from "../../vault/reels-avaliacao.js";
import { importarReels } from "../../vault/reels.js";

export const description = "Importa Reels, analisa vídeos com o Gemini e avalia dicas com o Claude.";

export async function run(args: string[]): Promise<number> {
    const uso = "Uso: brain reels importar\n     brain reels analisar [--max N] (padrão: 2)\n"
        + "     brain reels avaliar [--max N] (padrão: 2)\n";
    if (args.length === 0 || args.includes("--help") || args.includes("-h")) {
        process.stdout.write(uso);
        return 0;
    }
    const etapa = args[0] === "analisar" ? analisarReels : args[0] === "avaliar" ? avaliarReels : undefined;
    const max = args.length === 1 ? 2 : Number(args[2]);
    const comMax = etapa && args.length === 3 && args[1] === "--max"
        && /^[1-9]\d*$/.test(args[2]!) && Number.isSafeInteger(max);
    if (!comMax && (args.length !== 1 || (!etapa && args[0] !== "importar"))) {
        process.stderr.write(uso);
        return 2;
    }
    try {
        const { resumo, avisos, ignorados } = etapa ? await etapa(max) : importarReels();
        for (const aviso of avisos) {
            process.stderr.write(`Aviso: ${aviso}\n`);
        }
        for (const ignorado of ignorados) {
            process.stderr.write(`Ignorado: ${ignorado}\n`);
        }
        process.stdout.write(`Reels: ${resumo}\n`);
        return 0;
    } catch (erro) {
        const componente = args[0] === "avaliar" ? "reels-avaliacao" : etapa ? "reels-analise" : "reels";
        recordHealth(componente, false, String(erro));
        throw erro;
    }
}
