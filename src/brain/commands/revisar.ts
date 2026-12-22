import {
    aplicarRevisao,
    montarContexto,
    projetosComNovidade,
    proporPropostas,
    validarItens,
    type AcoesPorId,
    type ResultadoAplicar,
} from "../../vault/revisao.js";
import { aplicarDecisoesDoAgente, contextoRevisorTexto, slugsComPendentes } from "../../vault/revisao-agente.js";

export const description = "Revisão do log: propõe decisões/aprendizados; o agente revisor aprova ou descarta.";

function printUsage(stream: NodeJS.WriteStream): void {
    stream.write(
        [
            "Uso:",
            "  brain revisar tem-novidade           exit 0 (e lista os slugs) se há log novo desde o cursor",
            "  brain revisar contexto <slug>        log novo + notas existentes + estado.md, para o agente propor",
            "  brain revisar propor <slug>          lê do stdin [{ tipo, titulo, conteudo, porque? }]",
            "  brain revisar aplicar                grava as propostas marcadas [x] e descarta as [-] / ~~riscadas~~",
            "  brain revisar aprovar <id…>          o mesmo que marcar [x] e aplicar",
            "  brain revisar descartar <id…>        o mesmo que marcar [-] e aplicar",
            "  brain revisar fila                   slugs com propostas esperando o agente revisor (exit 1 se nenhum)",
            "  brain revisar fila <slug>            JSON das propostas pendentes, para o agente revisor",
            "  brain revisar decidir <slug>         lê do stdin [{ id, acao: aprovar|descartar, motivo }] e aplica",
            "",
        ].join("\n"),
    );
}

async function readStdin(): Promise<string> {
    const chunks: Buffer[] = [];
    for await (const chunk of process.stdin) {
        chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : (chunk as Buffer));
    }
    return Buffer.concat(chunks).toString("utf-8");
}

function reportar(resultado: ResultadoAplicar): number {
    process.stdout.write(
        `${resultado.aprovadas.length} aprovada(s), ${resultado.descartadas.length} descartada(s).\n`,
    );
    for (const erro of resultado.erros) {
        process.stderr.write(`[erro] ${erro}\n`);
    }
    return resultado.erros.length > 0 ? 1 : 0;
}

function aplicarPorIds(ids: string[], acao: "aprovar" | "descartar"): number {
    if (ids.length === 0) {
        process.stderr.write(`Informe ao menos um id: brain revisar ${acao} <id…>\n`);
        return 2;
    }
    const acoes: AcoesPorId = new Map(ids.map((id) => [id, acao]));
    return reportar(aplicarRevisao(acoes));
}

export async function run(args: string[]): Promise<number> {
    const [sub, ...resto] = args;

    if (sub === undefined || sub === "--help" || sub === "-h") {
        printUsage(sub === undefined ? process.stderr : process.stdout);
        return sub === undefined ? 2 : 0;
    }

    switch (sub) {
        case "tem-novidade": {
            const slugs = projetosComNovidade();
            if (slugs.length === 0) {
                return 1;
            }
            process.stdout.write(`${slugs.join("\n")}\n`);
            return 0;
        }

        case "contexto": {
            const slug = resto[0];
            if (slug === undefined || resto.length > 1) {
                printUsage(process.stderr);
                return 2;
            }
            process.stdout.write(montarContexto(slug));
            return 0;
        }

        case "propor": {
            const slug = resto[0];
            if (slug === undefined || resto.length > 1) {
                printUsage(process.stderr);
                return 2;
            }

            let bruto: unknown;
            try {
                bruto = JSON.parse(await readStdin());
            } catch {
                process.stderr.write("O stdin não é um JSON válido.\n");
                return 1;
            }

            const itens = validarItens(bruto);
            const { adicionadas, jaPendentes, cursorAvancou } = await proporPropostas(slug, itens);
            process.stdout.write(
                `${adicionadas.length} proposta(s) adicionada(s)`
                + `${jaPendentes > 0 ? `, ${jaPendentes} já estava(m) pendente(s)` : ""}.\n`,
            );
            if (!cursorAvancou) {
                process.stderr.write(
                    `[aviso] o cursor de "${slug}" não avançou: rode "brain revisar contexto ${slug}" `
                    + "antes de propor, para marcar como revisto só o que foi lido.\n",
                );
            }
            return 0;
        }

        case "aplicar": {
            if (resto.length > 0) {
                printUsage(process.stderr);
                return 2;
            }
            return reportar(aplicarRevisao());
        }

        case "aprovar":
        case "descartar":
            return aplicarPorIds(resto, sub);

        case "fila": {
            const [slug] = resto;
            if (slug === undefined) {
                const slugs = slugsComPendentes();
                for (const s of slugs) process.stdout.write(`${s}\n`);
                return slugs.length > 0 ? 0 : 1;
            }
            process.stdout.write(`${contextoRevisorTexto(slug)}\n`);
            return 0;
        }

        case "decidir": {
            const [slug] = resto;
            if (slug === undefined) {
                printUsage(process.stderr);
                return 2;
            }
            let bruto: unknown;
            try {
                bruto = JSON.parse(await readStdin());
            } catch {
                process.stderr.write("O stdin não é um JSON válido.\n");
                return 1;
            }
            const resultado = aplicarDecisoesDoAgente(slug, bruto);
            for (const motivo of resultado.ignoradas) {
                process.stderr.write(`[ignorada] ${motivo}\n`);
            }
            if (resultado.semDecisao > 0) {
                process.stdout.write(`${resultado.semDecisao} proposta(s) sem decisão continuam na fila.\n`);
            }
            return reportar(resultado);
        }

        default:
            process.stderr.write(`Subcomando desconhecido: "${sub}".\n`);
            printUsage(process.stderr);
            return 2;
    }
}
