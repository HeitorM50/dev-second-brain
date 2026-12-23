// Chamada ao Claude Code (cota do Heitor) usada pela análise e pela avaliação dos Reels.
import { execFile } from "node:child_process";
import { delimiter } from "node:path";
import { expandHome } from "./paths.js";

// Só mensagens produzidas por nós podem chegar à Saúde e ao estado. Erros de rede, de
// processo e de validação podem conter a chave ou a resposta inteira.
export class FalhaReel extends Error {}

export async function rodarClaude(prompt: string, args: string[], cwd?: string, timeout = 4 * 60_000): Promise<unknown> {
    const bin = process.env.BRAIN_CLAUDE_BIN?.trim() || "claude";
    const PATH = [process.env.PATH, expandHome("~/.local/bin")].filter(Boolean).join(delimiter);
    const saida = await new Promise<string>((resolve, reject) => {
        const falha = new FalhaReel("falha ao consultar o Claude");
        const filho = execFile(bin, ["-p", "--model", "sonnet", ...args], {
            cwd, encoding: "utf-8", timeout, killSignal: "SIGKILL", maxBuffer: 256 * 1024,
            env: { ...process.env, PATH, BRAIN_HOOKS_DISABLED: "1", GEMINI_API_KEY: undefined },
        }, (erro, stdout) => erro ? reject(falha) : resolve(stdout));
        filho.stdin!.on("error", () => reject(falha)).end(prompt);
    });
    try {
        // O shim do mise imprime "mise … tools: claude@x" no stdout antes da resposta:
        // pega só o objeto JSON, do primeiro "{" ao último "}".
        const inicio = saida.indexOf("{");
        const fim = saida.lastIndexOf("}");
        return JSON.parse(saida.slice(inicio, fim + 1));
    } catch {
        throw new FalhaReel("resposta inválida do Claude");
    }
}
