import {
    contextoSugestoes,
    precisaSugestoes,
    projetosQuePrecisamSugestoes,
    salvarSugestoes,
    type SugestaoItem,
} from "../../vault/sugestoes.js";

export const description = "Gera contexto e salva sugestões semanais de melhoria por projeto.";

function printUsage(stream: NodeJS.WriteStream): void {
    stream.write(
        [
            "Uso:",
            "  brain sugestoes precisa [slug]",
            "  brain sugestoes contexto <slug>",
            "  brain sugestoes salvar <slug>   (JSON [{ texto, porque }] lido do stdin)",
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

function runPrecisa(args: string[]): number {
    if (args.length > 1) {
        process.stderr.write(`Argumento inesperado: "${args[1]}".\n`);
        printUsage(process.stderr);
        return 2;
    }

    const slug = args[0];
    if (slug !== undefined) {
        if (slug.startsWith("-")) {
            process.stderr.write(`Flag desconhecida: "${slug}".\n`);
            printUsage(process.stderr);
            return 2;
        }
        if (precisaSugestoes(slug)) {
            process.stdout.write(`${slug}\n`);
            return 0;
        }
        return 1;
    }

    const projetos = projetosQuePrecisamSugestoes();
    for (const p of projetos) {
        process.stdout.write(`${p.slug}\n`);
    }
    return projetos.length > 0 ? 0 : 1;
}

function runContexto(args: string[]): number {
    if (args.length !== 1 || args[0] === undefined || args[0].startsWith("-")) {
        process.stderr.write("Informe exatamente um slug de projeto.\n");
        printUsage(process.stderr);
        return 2;
    }

    const texto = contextoSugestoes(args[0]);
    process.stdout.write(texto);
    return 0;
}

async function runSalvar(args: string[]): Promise<number> {
    if (args.length !== 1 || args[0] === undefined || args[0].startsWith("-")) {
        process.stderr.write("Informe exatamente um slug de projeto.\n");
        printUsage(process.stderr);
        return 2;
    }

    const raw = (await readStdin()).trim();
    if (raw.length === 0) {
        throw new Error("Stdin vazio: envie um array JSON [{ texto, porque }].");
    }

    let parsed: unknown;
    try {
        parsed = JSON.parse(raw) as unknown;
    } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        throw new Error(`JSON inválido no stdin: ${msg}`);
    }

    const res = salvarSugestoes(args[0], parsed as SugestaoItem[]);
    process.stdout.write(`${res.path}\n`);
    return 0;
}

export async function run(args: string[]): Promise<number> {
    if (args.length === 0 || args.includes("--help") || args.includes("-h")) {
        printUsage(process.stdout);
        return 0;
    }

    const [sub, ...rest] = args;
    switch (sub) {
        case "precisa":
            return runPrecisa(rest);
        case "contexto":
            return runContexto(rest);
        case "salvar":
            return runSalvar(rest);
        default:
            process.stderr.write(`Subcomando desconhecido: "${sub}".\n`);
            printUsage(process.stderr);
            return 2;
    }
}
