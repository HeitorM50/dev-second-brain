// Única porta do plugin para programas externos (brain, gh, orca-ide).
// Usa execFile, sem shell: argumentos vão como lista, então um título de issue ou uma
// mensagem do chat nunca vira comando (D3). Não importa "obsidian": é testável no Node.
import { execFile } from "node:child_process";

export type ResultadoCli = {
    codigo: number;
    stdout: string;
    stderr: string;
};

export type OpcoesCli = {
    cwd?: string;
    timeoutMs?: number;
    env?: NodeJS.ProcessEnv;
    /** Texto enviado na entrada padrão do processo (ex.: corpo de um log). */
    entrada?: string;
};

/**
 * Roda `bin args...` e devolve código, stdout e stderr. Nunca rejeita por código de saída
 * diferente de zero: quem chama decide. Rejeita só se o programa nem puder ser iniciado
 * (ex.: ENOENT, caminho errado nas configurações).
 */
export function rodar(bin: string, args: string[], opcoes: OpcoesCli = {}): Promise<ResultadoCli> {
    return new Promise((resolve, reject) => {
        const filho = execFile(
            bin,
            args,
            {
                cwd: opcoes.cwd,
                timeout: opcoes.timeoutMs ?? 30_000,
                env: opcoes.env ?? process.env,
                maxBuffer: 16 * 1024 * 1024,
                encoding: "utf-8",
            },
            (erro, stdout, stderr) => {
                if (erro !== null && typeof (erro as NodeJS.ErrnoException).code === "string") {
                    // Código textual (ENOENT, EACCES...) = o processo não iniciou.
                    reject(new Error(`Não consegui executar ${bin}: ${erro.message}`));
                    return;
                }
                const codigo = erro === null ? 0 : typeof erro.code === "number" ? erro.code : 1;
                resolve({ codigo, stdout, stderr });
            },
        );
        if (opcoes.entrada !== undefined) {
            filho.stdin?.end(opcoes.entrada);
        }
    });
}

/** Igual a `rodar`, mas exige código 0 e devolve o stdout interpretado como JSON. */
export async function rodarJson<T>(bin: string, args: string[], opcoes: OpcoesCli = {}): Promise<T> {
    const r = await rodar(bin, args, opcoes);
    if (r.codigo !== 0) {
        throw new Error(`${bin} ${args[0] ?? ""} saiu com código ${r.codigo}: ${r.stderr.trim() || r.stdout.trim()}`);
    }
    try {
        return JSON.parse(r.stdout) as T;
    } catch {
        throw new Error(`${bin} ${args[0] ?? ""} não devolveu JSON válido.`);
    }
}
