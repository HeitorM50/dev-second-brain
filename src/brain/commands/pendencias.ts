import {
    adicionarPendencia,
    concluirPendencia,
    isValidHora,
    isValidIsoDate,
    listarPendencias,
    removerPendencia,
} from "../../vault/pendencias.js";

export const description = "Lista, adiciona, conclui e remove pendências em pendencias.md.";

function printUsage(stream: NodeJS.WriteStream): void {
    stream.write(
        [
            "Uso:",
            "  brain pendencias listar [--json] [--todas]",
            "  brain pendencias adicionar --categoria <nome> --texto <t> [--prazo AAAA-MM-DD] [--hora HH:MM] [--json]",
            "  brain pendencias concluir --id <id> [--json]",
            "  brain pendencias remover --id <id> [--json]",
            "",
        ].join("\n"),
    );
}

function runListar(args: string[]): number {
    if (args.includes("--help") || args.includes("-h")) {
        printUsage(process.stdout);
        return 0;
    }

    let asJson = false;
    let todas = false;

    for (const arg of args) {
        if (arg === "--json") {
            asJson = true;
        } else if (arg === "--todas") {
            todas = true;
        } else {
            process.stderr.write(`Argumento desconhecido em "pendencias listar": "${arg}".\n`);
            printUsage(process.stderr);
            return 2;
        }
    }

    const categorias = listarPendencias({ todas });

    if (asJson) {
        process.stdout.write(`${JSON.stringify({ categorias }, null, 2)}\n`);
        return 0;
    }

    if (categorias.length === 0) {
        process.stdout.write("Nenhuma pendência encontrada.\n");
        return 0;
    }

    const lines: string[] = [];
    for (const cat of categorias) {
        if (lines.length > 0) {
            lines.push("");
        }
        lines.push(`## ${cat.nome}`);
        for (const item of cat.itens) {
            const marca = item.feito ? "x" : " ";
            const prazo = item.prazo !== null
                ? ` (${item.prazo}${item.hora !== null ? ` ${item.hora}` : ""})`
                : "";
            lines.push(`- [${marca}] ${item.id}  ${item.texto}${prazo}`);
        }
    }
    lines.push("");
    process.stdout.write(lines.join("\n"));
    return 0;
}

const ADD_FLAGS = new Set(["--categoria", "--texto", "--prazo", "--hora", "--json", "--help", "-h"]);

function runAdicionar(args: string[]): number {
    if (args.includes("--help") || args.includes("-h")) {
        printUsage(process.stdout);
        return 0;
    }

    let categoria: string | undefined;
    let texto: string | undefined;
    let prazo: string | undefined;
    let hora: string | undefined;
    let asJson = false;

    for (let i = 0; i < args.length; i++) {
        const arg = args[i];
        if (arg === undefined) {
            continue;
        }
        if (arg === "--json") {
            asJson = true;
            continue;
        }

        if (!arg.startsWith("--")) {
            process.stderr.write(`Argumento inesperado: "${arg}".\n`);
            printUsage(process.stderr);
            return 2;
        }

        const eq = arg.indexOf("=");
        const flag = eq === -1 ? arg : arg.slice(0, eq);
        if (!ADD_FLAGS.has(flag)) {
            process.stderr.write(`Flag desconhecida em "pendencias adicionar": "${flag}".\n`);
            printUsage(process.stderr);
            return 2;
        }

        let value: string;
        if (eq !== -1) {
            value = arg.slice(eq + 1);
        } else {
            const next = args[i + 1];
            if (next === undefined || ADD_FLAGS.has(next)) {
                process.stderr.write(`Flag "${flag}" exige um valor.\n`);
                printUsage(process.stderr);
                return 2;
            }
            value = next;
            i++;
        }

        if (flag === "--categoria") {
            categoria = value;
        } else if (flag === "--texto") {
            texto = value;
        } else if (flag === "--prazo") {
            prazo = value;
        } else if (flag === "--hora") {
            hora = value;
        }
    }

    const cleanCategoria = categoria?.trim();
    const cleanTexto = texto?.trim();
    if (cleanCategoria === undefined || cleanCategoria.length === 0) {
        process.stderr.write("Informe --categoria <nome>.\n");
        printUsage(process.stderr);
        return 2;
    }
    if (cleanTexto === undefined || cleanTexto.length === 0) {
        process.stderr.write("Informe --texto <texto>.\n");
        printUsage(process.stderr);
        return 2;
    }

    const cleanPrazo = prazo?.trim();
    if (cleanPrazo !== undefined && !isValidIsoDate(cleanPrazo)) {
        process.stderr.write(`Prazo inválido "${cleanPrazo}": use AAAA-MM-DD.\n`);
        printUsage(process.stderr);
        return 2;
    }

    const cleanHora = hora?.trim();
    if (cleanHora !== undefined) {
        if (cleanPrazo === undefined) {
            process.stderr.write("Não é possível usar --hora sem informar --prazo.\n");
            printUsage(process.stderr);
            return 2;
        }
        if (!isValidHora(cleanHora)) {
            process.stderr.write(`Hora inválida "${cleanHora}": use HH:MM.\n`);
            printUsage(process.stderr);
            return 2;
        }
    }

    const item = adicionarPendencia({
        categoria: cleanCategoria,
        texto: cleanTexto,
        ...(cleanPrazo !== undefined ? { prazo: cleanPrazo } : {}),
        ...(cleanHora !== undefined ? { hora: cleanHora } : {}),
    });

    if (asJson) {
        process.stdout.write(`${JSON.stringify({ item }, null, 2)}\n`);
    } else {
        process.stdout.write(`Pendência adicionada (${item.id}): ${item.texto}\n`);
    }
    return 0;
}

const ID_FLAGS = new Set(["--id", "--json", "--help", "-h"]);

function parseIdArgs(
    subName: string,
    args: string[],
): { id: string; asJson: boolean } | null {
    let id: string | undefined;
    let asJson = false;

    for (let i = 0; i < args.length; i++) {
        const arg = args[i];
        if (arg === undefined) {
            continue;
        }
        if (arg === "--json") {
            asJson = true;
            continue;
        }
        if (!arg.startsWith("--")) {
            process.stderr.write(`Argumento inesperado em "pendencias ${subName}": "${arg}".\n`);
            return null;
        }

        const eq = arg.indexOf("=");
        const flag = eq === -1 ? arg : arg.slice(0, eq);
        if (flag !== "--id") {
            process.stderr.write(`Flag desconhecida em "pendencias ${subName}": "${flag}".\n`);
            return null;
        }

        if (eq !== -1) {
            id = arg.slice(eq + 1);
        } else {
            const next = args[i + 1];
            if (next === undefined || ID_FLAGS.has(next)) {
                process.stderr.write('Flag "--id" exige um valor.\n');
                return null;
            }
            id = next;
            i++;
        }
    }

    const cleanId = id?.trim();
    if (cleanId === undefined || cleanId.length === 0) {
        process.stderr.write("Informe --id <id>.\n");
        return null;
    }

    return { id: cleanId, asJson };
}

function runConcluir(args: string[]): number {
    if (args.includes("--help") || args.includes("-h")) {
        printUsage(process.stdout);
        return 0;
    }

    const parsed = parseIdArgs("concluir", args);
    if (parsed === null) {
        printUsage(process.stderr);
        return 2;
    }

    const item = concluirPendencia(parsed.id);
    if (item === null) {
        process.stderr.write(`Pendência não encontrada: "${parsed.id}".\n`);
        return 1;
    }

    if (parsed.asJson) {
        process.stdout.write(`${JSON.stringify({ item }, null, 2)}\n`);
    } else {
        process.stdout.write(`Pendência concluída (${item.id}): ${item.texto}\n`);
    }
    return 0;
}

function runRemover(args: string[]): number {
    if (args.includes("--help") || args.includes("-h")) {
        printUsage(process.stdout);
        return 0;
    }

    const parsed = parseIdArgs("remover", args);
    if (parsed === null) {
        printUsage(process.stderr);
        return 2;
    }

    const removed = removerPendencia(parsed.id);
    if (!removed) {
        process.stderr.write(`Pendência não encontrada: "${parsed.id}".\n`);
        return 1;
    }

    if (parsed.asJson) {
        process.stdout.write(`${JSON.stringify({ removido: parsed.id }, null, 2)}\n`);
    } else {
        process.stdout.write(`Pendência removida (${parsed.id}).\n`);
    }
    return 0;
}

export async function run(args: string[]): Promise<number> {
    const [sub, ...rest] = args;

    if (sub === undefined || sub === "--help" || sub === "-h") {
        printUsage(process.stdout);
        return 0;
    }

    if (sub === "listar") {
        return runListar(rest);
    }
    if (sub === "adicionar") {
        return runAdicionar(rest);
    }
    if (sub === "concluir") {
        return runConcluir(rest);
    }
    if (sub === "remover") {
        return runRemover(rest);
    }

    process.stderr.write(`Subcomando desconhecido em "pendencias": "${sub}".\n`);
    printUsage(process.stderr);
    return 2;
}
