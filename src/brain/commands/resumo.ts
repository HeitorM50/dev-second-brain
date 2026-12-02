import { MAX_ENVIOS_POR_DIA, orcaBin, processarResumo } from "../../vault/fila.js";

export const description = "Consolida a fila de e-mails num único resumo e envia via Orca Gmail.";

function printUsage(stream: NodeJS.WriteStream): void {
    stream.write(
        [
            "Uso:",
            "  brain resumo [--enviar] [--dry-run]",
            "",
        ].join("\n"),
    );
}

export async function run(args: string[]): Promise<number> {
    if (args.includes("--help") || args.includes("-h")) {
        printUsage(process.stdout);
        return 0;
    }

    let enviar = false;
    let dryRun = false;

    for (const arg of args) {
        if (arg === "--enviar") {
            enviar = true;
        } else if (arg === "--dry-run") {
            dryRun = true;
        } else {
            process.stderr.write(`Argumento desconhecido: "${arg}".\n`);
            printUsage(process.stderr);
            return 2;
        }
    }

    const res = processarResumo({ enviar, dryRun });

    if (res.motivo === "fila-vazia") {
        process.stdout.write("Fila vazia; nada a enviar.\n");
        return 0;
    }

    if (res.motivo === "limite-diario") {
        process.stdout.write(
            `Teto diário de envios atingido (${res.enviosHoje}/${MAX_ENVIOS_POR_DIA}); ${res.itensCount} item(ns) preservado(s) na fila.\n`,
        );
        return 0;
    }

    if (res.motivo === "enviado") {
        process.stdout.write(
            `Resumo enviado para ${res.destinatario} (${res.itensCount} item(ns), rascunho ${res.draftId}, envio ${res.enviosHoje}/${MAX_ENVIOS_POR_DIA} hoje).\n`,
        );
        return 0;
    }

    // preview ou dry-run
    const lines: string[] = [];
    if (dryRun) {
        const dest = res.destinatario ?? "(destinatário não configurado em .brain/config.json)";
        lines.push(`[dry-run] Comando: ${orcaBin()} gmail draft --to ${dest} --subject ${JSON.stringify(res.assunto ?? "")} --body-file <tmp> --json && ${orcaBin()} gmail send <draft-id>`);
    }
    lines.push(`Assunto: ${res.assunto ?? ""}`, "", res.corpo ?? "");
    process.stdout.write(lines.join("\n"));
    return 0;
}
