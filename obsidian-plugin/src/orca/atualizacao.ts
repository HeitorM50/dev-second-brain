// Coleta do estado do Coordenador de UM projeto, sem efeito colateral: devolve um retrato e
// quem chamou decide se ainda vale (o usuário pode ter trocado de projeto no meio).
// `Compartilhador` evita duas coletas iguais ao mesmo tempo, mas nunca mistura projetos.
import { comandos, repoCadastrado, tituloCoordenador, type Projeto } from "./chat-modelo";
import { escolherRun, type RunEstado } from "./runs";
import { acharCoordenador, detectarEstado, interpretarLeitura, interpretarTerminais, ultimasLinhas, type EstadoCoordenador, type TerminalOrca } from "./terminal";

export type Retrato = {
    repoOk: boolean | null;
    terminal: TerminalOrca | null;
    estado: EstadoCoordenador;
    run: RunEstado | null;
    /** Últimas linhas da tela, para o "Ver resposta" (null sem terminal). */
    resposta: string | null;
    erro: string;
};

export type Dependencias = {
    orca: (args: string[]) => Promise<{ codigo: number; stdout: string; stderr: string }>;
    lerRuns: () => Promise<RunEstado[]>;
};

export async function coletarRetrato(projeto: Projeto, repoOkAnterior: boolean | null, dep: Dependencias, linhasResposta: number): Promise<Retrato> {
    let repoOk = repoOkAnterior;
    try {
        if (repoOk === null) {
            const repos = await dep.orca(comandos.repos());
            repoOk = repos.codigo === 0 && repoCadastrado(JSON.parse(repos.stdout), projeto.repo);
        }
        const lista = await dep.orca(comandos.listar());
        if (lista.codigo !== 0) throw new Error(lista.stderr.trim() || "orca terminal list falhou");
        let terminal = acharCoordenador(interpretarTerminais(JSON.parse(lista.stdout)), tituloCoordenador(projeto.slug));

        let tela: string | null = null;
        if (terminal !== null) {
            const r = await dep.orca(comandos.lerTela(terminal.handle, 200));
            const leitura = r.codigo === 0 ? interpretarLeitura(JSON.parse(r.stdout)) : null;
            tela = leitura?.texto ?? null;
            if (leitura !== null && !leitura.rodando) terminal = null;
        }
        const run = escolherRun(await dep.lerRuns(), projeto.slug, projeto.repo);
        return {
            repoOk,
            terminal,
            estado: detectarEstado(tela, terminal !== null),
            run,
            resposta: terminal !== null && tela !== null ? ultimasLinhas(tela, linhasResposta) : null,
            erro: "",
        };
    } catch (e) {
        return { repoOk, terminal: null, estado: "parado", run: null, resposta: null, erro: `Orca não respondeu: ${e instanceof Error ? e.message : String(e)}` };
    }
}

/** Reaproveita a coleta em andamento só para a mesma chave (slug do projeto). */
export class Compartilhador<T> {
    private atual: { chave: string; promessa: Promise<T> } | null = null;

    executar(chave: string, fn: () => Promise<T>): Promise<T> {
        if (this.atual?.chave === chave) return this.atual.promessa;
        const item: { chave: string; promessa: Promise<T> } = {
            chave,
            promessa: fn().finally(() => {
                // Só limpa se ninguém tomou o lugar: a coleta de A não apaga a de B.
                if (this.atual === item) this.atual = null;
            }),
        };
        this.atual = item;
        return item.promessa;
    }
}
