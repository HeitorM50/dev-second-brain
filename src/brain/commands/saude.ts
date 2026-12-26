import { readHealth, recordHealth } from "../../health.js";
import { contarLeituras } from "../../leituras.js";
import { run as atualizarPainel } from "./painel.js";

export const description = "Mostra a Saúde; com `registrar`, grava o resultado de um job agendado.";

const COMPONENTE = /^[a-z0-9-]+$/;
const MAX_DETALHE = 300;

function printUsage(stream: NodeJS.WriteStream): void {
    stream.write("Uso: brain saude   (situação de cada componente e buscas em 30 dias)\n"
        + "     brain saude registrar <componente> <ok|falha> [detalhe]\n");
}

/**
 * O detalhe pode trazer a saída de um programa qualquer e vai parar no Início.md: vira uma
 * linha só e perde os delimitadores de comentário, que marcam onde cada seção do painel acaba.
 */
function limparDetalhe(texto: string): string {
    return texto.replace(/<!--|-->/g, " ").replace(/\s+/g, " ").trim().slice(0, MAX_DETALHE);
}

export async function run(args: string[]): Promise<number> {
    if (args.includes("--help") || args.includes("-h")) {
        printUsage(process.stdout);
        return 0;
    }

    if (args.length === 0) {
        for (const [nome, { ok, at, detail }] of Object.entries(readHealth())) {
            process.stdout.write(`${ok ? "ok   " : "FALHA"} ${nome} (${at})${detail !== undefined ? ` — ${detail}` : ""}\n`);
        }
        process.stdout.write(`Buscas nas notas em 30 dias: ${contarLeituras()}\n`);
        return 0;
    }

    const [acao, componente, status, ...resto] = args;
    if (
        acao !== "registrar"
        || componente === undefined || !COMPONENTE.test(componente)
        || (status !== "ok" && status !== "falha")
    ) {
        printUsage(process.stderr);
        return 2;
    }

    const ok = status === "ok";
    const estavaOk = readHealth()[componente]?.ok ?? true;
    const detalhe = limparDetalhe(resto.join(" "));
    recordHealth(componente, ok, detalhe.length > 0 ? detalhe : undefined);

    // O painel completo só roda às 07:00. Quando o semáforo MUDA de cor, atualiza na hora:
    // a falha das 20h aparece às 20h, e o conserto também. Sem mudança, não gera commit à toa.
    if (estavaOk !== ok) {
        return atualizarPainel([]);
    }
    return 0;
}
