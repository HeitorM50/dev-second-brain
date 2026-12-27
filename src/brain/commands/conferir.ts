import { type Achado, conferirProjeto, type Grau, regrasLigadas } from "../../vault/conferir.js";
import { getProject, listProjects } from "../../vault/projects.js";

export const description = "Confere o que o estado.md afirma contra o git e o disco (só lê).";

const GRAUS: Grau[] = ["contradiz", "suspeito", "não verificável"];

function printUsage(stream: NodeJS.WriteStream): void {
    stream.write(
        [
            "Uso:",
            "  brain conferir [slug] [--json] [--todas]",
            "    sem slug: todos os projetos não arquivados",
            "    --todas:  inclui as regras desligadas por errarem demais",
            "Graus:",
            "  contradiz        um fato de agora torna a frase falsa",
            "  suspeito         o fato enfraquece a frase, mas ela ainda pode ser verdadeira",
            "  não verificável  o git e o disco não conseguem julgar",
            "",
        ].join("\n"),
    );
}

function contar(achados: Achado[]): string {
    return GRAUS.map((grau) => `${achados.filter((a) => a.grau === grau).length} ${grau}`).join(" · ");
}

function imprimir(achados: Achado[], conferidos: number): void {
    const linhas: string[] = [];
    for (const slug of new Set(achados.map((a) => a.projeto))) {
        linhas.push(slug);
        for (const grau of GRAUS) {
            for (const a of achados.filter((x) => x.projeto === slug && x.grau === grau)) {
                linhas.push(`  [${a.grau}] "${a.frase}"`, `      → ${a.evidencia} (${a.regra})`);
            }
        }
        linhas.push("");
    }
    linhas.push(`${conferidos} projeto(s) conferido(s): ${contar(achados)}.`, "");
    process.stdout.write(linhas.join("\n"));
}

export async function run(args: string[]): Promise<number> {
    if (args.includes("--help") || args.includes("-h")) {
        printUsage(process.stdout);
        return 0;
    }

    let slug: string | undefined;
    for (const arg of args) {
        if (arg === "--json" || arg === "--todas") {
            continue;
        }
        if (arg.startsWith("-") || slug !== undefined) {
            process.stderr.write(`Argumento inesperado: "${arg}".\n`);
            printUsage(process.stderr);
            return 2;
        }
        slug = arg;
    }

    const todos = listProjects();
    let alvos = todos.filter((p) => p.status !== "arquivado");
    if (slug !== undefined) {
        const project = getProject(slug);
        if (project === null) {
            process.stderr.write(`Projeto "${slug}" não encontrado.\n`);
            return 1;
        }
        alvos = [project];
    }

    const regras = regrasLigadas(args.includes("--todas"));
    const achados: Achado[] = [];
    const erros: { projeto: string; erro: string }[] = [];
    for (const project of alvos) {
        try {
            achados.push(...conferirProjeto(project, { regras, projetos: todos }));
        } catch (error) {
            // Um repositório ruim não esconde os achados dos outros.
            erros.push({ projeto: project.slug, erro: error instanceof Error ? error.message : String(error) });
        }
    }

    if (args.includes("--json")) {
        process.stdout.write(`${JSON.stringify({ projetos: alvos.map((p) => p.slug), achados, erros }, null, 2)}\n`);
    } else {
        imprimir(achados, alvos.length - erros.length);
    }
    for (const { projeto, erro } of erros) {
        process.stderr.write(`[aviso] ${projeto} não foi conferido: ${erro}\n`);
    }
    return erros.length > 0 ? 3 : 0;
}
