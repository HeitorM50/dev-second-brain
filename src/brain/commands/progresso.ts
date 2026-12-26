import {
    contextoProgresso, gravarProgresso, projetosComProgresso, type ItemProgresso,
} from "../../vault/roadmap-progresso.js";
import { neutralizarDelimitadoresNaoConfiaveis } from "../../vault/sugestoes.js";

export const description = "Marca no roadmap da semana o que commits e log provam que foi feito.";

function printUsage(stream: NodeJS.WriteStream): void {
    stream.write([
        "Uso:",
        "  brain progresso precisa                                 (slugs com prova nova; exit 1 se nenhum)",
        "  brain progresso contexto <slug> [--semana AAAA-MM-DD]   (tarefas abertas e provas, em JSON)",
        "  brain progresso gravar <slug>                           (lê do stdin [{indice, provas}] e marca)",
        "",
    ].join("\n"));
}

function validar(raw: string): ItemProgresso[] {
    const dados: unknown = JSON.parse(raw);
    if (!Array.isArray(dados)) {
        throw new Error("Esperado um array JSON.");
    }
    return dados.flatMap((d: unknown) => {
        const { indice, provas } = (d ?? {}) as { indice?: unknown; provas?: unknown };
        return Number.isInteger(indice) && Array.isArray(provas) && provas.every((p) => typeof p === "string")
            ? [{ indice: indice as number, provas: provas as string[] }] : [];
    });
}

export async function run(args: string[]): Promise<number> {
    if (args.includes("--help") || args.includes("-h")) {
        printUsage(process.stdout);
        return 0;
    }
    const [acao, slug, flag, semana] = args;
    try {
        if (acao === "precisa" && args.length === 1) {
            const slugs = projetosComProgresso();
            process.stdout.write(slugs.map((s) => `${s}\n`).join(""));
            return slugs.length > 0 ? 0 : 1;
        }
        if (acao === "contexto" && slug !== undefined && (flag === undefined || (flag === "--semana" && semana !== undefined))) {
            process.stdout.write(`${neutralizarDelimitadoresNaoConfiaveis(contextoProgresso(slug, { semana }))}\n`);
            return 0;
        }
        if (acao === "gravar" && slug !== undefined && args.length === 2) {
            const partes: Buffer[] = [];
            for await (const parte of process.stdin) partes.push(Buffer.from(parte as Buffer));
            process.stdout.write(`${slug}: ${gravarProgresso(slug, validar(Buffer.concat(partes).toString("utf-8")))} marcada(s)\n`);
            return 0;
        }
    } catch (error) {
        process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
        return 1;
    }
    printUsage(process.stderr);
    return 2;
}
