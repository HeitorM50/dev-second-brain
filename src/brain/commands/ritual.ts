import {
    contextoRitual,
    precisaRoadmap,
    projetosQuePrecisamRoadmap,
    salvarRoadmap,
    statusRitual,
    verificarRitual,
    type RitualStatus,
} from "../../vault/ritual.js";

export const description = "Gerencia o ritual semanal (roadmap, cutucada e pré-reunião) dos projetos com reunião.";

function printUsage(stream: NodeJS.WriteStream): void {
    stream.write(
        [
            "Uso:",
            "  brain ritual status <slug> [--json]",
            "  brain ritual precisa-roadmap [slug]",
            "  brain ritual contexto <slug>",
            "  brain ritual salvar-roadmap <slug>   (markdown lido do stdin)",
            "  brain ritual verificar",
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

function renderStatus(s: RitualStatus): string {
    const desdeTexto =
        s.diasDesdeReuniao === 0
            ? "hoje"
            : s.diasDesdeReuniao === 1
                ? "há 1 dia"
                : `há ${s.diasDesdeReuniao} dias`;
    const ateTexto = s.diasAteReuniao === 1 ? "em 1 dia (amanhã)" : `em ${s.diasAteReuniao} dias`;

    const enviados: string[] = [];
    if (s.enviadoNoCiclo.roadmapAvisoEm !== undefined) {
        enviados.push(`aviso-roadmap (${s.enviadoNoCiclo.roadmapAvisoEm})`);
    }
    if (s.enviadoNoCiclo.cutucadaEm !== undefined) {
        enviados.push(`cutucada (${s.enviadoNoCiclo.cutucadaEm})`);
    }
    if (s.enviadoNoCiclo.preReuniaoEm !== undefined) {
        enviados.push(`pré-reunião (${s.enviadoNoCiclo.preReuniaoEm})`);
    }

    const commitsLinha =
        s.erroGit !== undefined
            ? `erro (${s.erroGit})`
            : String(s.commitsDesdeReuniao.length);

    const lines = [
        `Projeto: ${s.nome} (${s.slug})`,
        `Reunião: ${s.reuniao}`,
        `Última reunião: ${s.ultimaReuniao} (${desdeTexto})`,
        `Próxima reunião: ${s.proximaReuniao} (${ateTexto})`,
        `Commits desde a última reunião: ${commitsLinha}`,
        `Roadmap do ciclo (${s.segundaDoCiclo}): ${s.roadmapExiste ? "sim" : "não"} (${s.roadmapPath})`,
        `Precisa de roadmap: ${s.precisaRoadmap ? "sim" : "não"}`,
        `Enviado no ciclo: ${enviados.length > 0 ? enviados.join(", ") : "nenhum"}`,
        "",
    ];

    return lines.join("\n");
}

function runStatus(args: string[]): number {
    let slug: string | undefined;
    let asJson = false;

    for (const arg of args) {
        if (arg === "--json") {
            asJson = true;
        } else if (arg.startsWith("-")) {
            process.stderr.write(`Flag desconhecida: "${arg}".\n`);
            printUsage(process.stderr);
            return 2;
        } else if (slug === undefined) {
            slug = arg;
        } else {
            process.stderr.write(`Argumento inesperado: "${arg}".\n`);
            printUsage(process.stderr);
            return 2;
        }
    }

    if (slug === undefined) {
        process.stderr.write("Informe o slug do projeto.\n");
        printUsage(process.stderr);
        return 2;
    }

    const status = statusRitual(slug);
    if (asJson) {
        process.stdout.write(`${JSON.stringify(status, null, 2)}\n`);
        return 0;
    }

    process.stdout.write(renderStatus(status));
    return 0;
}

function runPrecisaRoadmap(args: string[]): number {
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
        return precisaRoadmap(slug) ? 0 : 1;
    }

    const projetos = projetosQuePrecisamRoadmap();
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

    const texto = contextoRitual(args[0]);
    process.stdout.write(texto);
    return 0;
}

async function runSalvarRoadmap(args: string[]): Promise<number> {
    if (args.length !== 1 || args[0] === undefined || args[0].startsWith("-")) {
        process.stderr.write("Informe exatamente um slug de projeto.\n");
        printUsage(process.stderr);
        return 2;
    }

    const markdown = await readStdin();
    const res = salvarRoadmap(args[0], markdown);
    process.stdout.write(`${res.path}\n`);
    return 0;
}

function runVerificar(args: string[]): number {
    if (args.length > 0) {
        process.stderr.write(`Argumento inesperado: "${args[0]}".\n`);
        printUsage(process.stderr);
        return 2;
    }

    const acoes = verificarRitual();
    if (acoes.length === 0) {
        process.stdout.write("Nenhuma ação de ritual necessária.\n");
        return 0;
    }

    for (const acao of acoes) {
        process.stdout.write(`Enfileirado [${acao.tipo}] (${acao.slug}): ${acao.assunto}\n`);
    }
    return 0;
}

export async function run(args: string[]): Promise<number> {
    if (args.length === 0 || args.includes("--help") || args.includes("-h")) {
        printUsage(process.stdout);
        return 0;
    }

    const [sub, ...rest] = args;
    switch (sub) {
        case "status":
            return runStatus(rest);
        case "precisa-roadmap":
            return runPrecisaRoadmap(rest);
        case "contexto":
            return runContexto(rest);
        case "salvar-roadmap":
            return runSalvarRoadmap(rest);
        case "verificar":
            return runVerificar(rest);
        default:
            process.stderr.write(`Subcomando desconhecido: "${sub}".\n`);
            printUsage(process.stderr);
            return 2;
    }
}
