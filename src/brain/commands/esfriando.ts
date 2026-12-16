import { esfriando, type EsfriandoItem } from "../../vault/atividade.js";

export const description = "Mostra projetos ativos e quais estão esfriando conforme o ritmo.";

function formatRitmo(ritmoDias: number): string {
    if (!Number.isFinite(ritmoDias)) {
        return "livre";
    }
    switch (ritmoDias) {
        case 1:
            return "diario";
        case 7:
            return "semanal";
        case 14:
            return "quinzenal";
        case 30:
            return "mensal";
        default:
            return `${ritmoDias}d`;
    }
}

function formatSituacao(item: EsfriandoItem): string {
    if (item.dias === null) {
        return `erro: ${item.erro ?? "sem atividade"}`;
    }
    if (item.atrasado) {
        return "esfriando";
    }
    return "ok";
}

function printUsage(stream: NodeJS.WriteStream): void {
    stream.write(
        [
            "Uso:",
            "  brain esfriando [--json]",
            "",
        ].join("\n"),
    );
}

function renderTable(items: EsfriandoItem[]): number {
    if (items.length === 0) {
        process.stdout.write("Nenhum projeto ativo registrado.\n");
        return 0;
    }

    const headers = ["PROJETO", "DIAS", "RITMO", "SITUAÇÃO"] as const;
    const rows = items.map((item) => [
        item.project.slug,
        item.dias === null ? "-" : String(item.dias),
        formatRitmo(item.project.ritmoDias),
        formatSituacao(item),
    ]);

    const widths = headers.map((header, col) =>
        Math.max(header.length, ...rows.map((row) => (row[col] ?? "").length)),
    );

    const formatRow = (cols: readonly string[]): string =>
        cols
            .map((cell, i) => (i === cols.length - 1 ? cell : cell.padEnd(widths[i] ?? 0)))
            .join("  ");

    const lines = [formatRow(headers), ...rows.map(formatRow), ""];
    process.stdout.write(lines.join("\n"));
    return 0;
}

export async function run(args: string[]): Promise<number> {
    if (args.includes("--help") || args.includes("-h")) {
        printUsage(process.stdout);
        return 0;
    }

    let asJson = false;
    for (const arg of args) {
        if (arg === "--json") {
            asJson = true;
        } else {
            process.stderr.write(`Argumento desconhecido: "${arg}".\n`);
            printUsage(process.stderr);
            return 2;
        }
    }

    const items = esfriando();

    if (asJson) {
        const payload = items.map((item) => ({
            slug: item.project.slug,
            nome: item.project.nome,
            repo: item.project.repo,
            dias: item.dias,
            ritmoDias: item.project.ritmoDias,
            ritmo: formatRitmo(item.project.ritmoDias),
            atrasado: item.atrasado,
            situacao: formatSituacao(item),
            ...(item.erro !== undefined ? { erro: item.erro } : {}),
        }));
        process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
        return 0;
    }

    return renderTable(items);
}
