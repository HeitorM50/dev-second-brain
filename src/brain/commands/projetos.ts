import { commitVault } from "../../vault/git.js";
import { addProject, getProject, isProjectStatus, listProjects, mudarStatus } from "../../vault/projects.js";
import { atualizarPainelSugestoes } from "../../vault/sugestoes.js";
import { atualizarSecoesDoPainel } from "./painel.js";

export const description = "Lista os projetos, adiciona um novo ou troca o status (ativo, pausado, arquivado).";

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

function printUsage(stream: NodeJS.WriteStream): void {
    stream.write(
        [
            "Uso:",
            "  brain projetos [--json]",
            "  brain projetos status <slug> <ativo|pausado|arquivado>",
            "    pausado: volto depois, sem cobranças; arquivado: acabou, sai também da revisão e do wiki",
            "  brain projetos add <slug> --repo <path> [--nome N] [--ritmo semanal] [--reuniao terça]",
            "",
        ].join("\n"),
    );
}

function renderJson(): number {
    const projects = listProjects();
    const payload = {
        projetos: projects.map((p) => ({
            slug: p.slug,
            nome: p.nome,
            status: p.status,
            repo: p.repo.length > 0 ? p.repo : null,
            ritmo: Number.isFinite(p.ritmoDias) ? formatRitmo(p.ritmoDias) : null,
            reuniao: p.reuniao ?? null,
        })),
    };
    process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
    return 0;
}

function renderTable(): number {
    const projects = listProjects();
    if (projects.length === 0) {
        process.stdout.write("Nenhum projeto registrado.\n");
        return 0;
    }

    const headers = ["SLUG", "STATUS", "RITMO", "REPO"] as const;
    const rows = projects.map((p) => [p.slug, p.status, formatRitmo(p.ritmoDias), p.repo]);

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

function parseAddArgs(args: string[]): {
    slug: string;
    repo: string;
    nome?: string;
    ritmo?: string;
    reuniao?: string;
} | null {
    let slug: string | undefined;
    let repo: string | undefined;
    let nome: string | undefined;
    let ritmo: string | undefined;
    let reuniao: string | undefined;

    for (let i = 0; i < args.length; i++) {
        const arg = args[i];
        if (arg === undefined) {
            continue;
        }

        if (arg.startsWith("--")) {
            const eq = arg.indexOf("=");
            const flag = eq === -1 ? arg : arg.slice(0, eq);
            let value: string | undefined;

            if (eq !== -1) {
                value = arg.slice(eq + 1);
            } else {
                const next = args[i + 1];
                if (next === undefined || next.startsWith("--")) {
                    process.stderr.write(`Flag "${flag}" exige um valor.\n`);
                    return null;
                }
                value = next;
                i++;
            }

            if (flag === "--repo") {
                repo = value;
            } else if (flag === "--nome") {
                nome = value;
            } else if (flag === "--ritmo") {
                ritmo = value;
            } else if (flag === "--reuniao") {
                reuniao = value;
            } else {
                process.stderr.write(`Flag desconhecida: "${flag}".\n`);
                return null;
            }
            continue;
        }

        if (slug === undefined) {
            slug = arg;
        } else {
            process.stderr.write(`Argumento posicional inesperado: "${arg}".\n`);
            return null;
        }
    }

    if (slug === undefined || repo === undefined) {
        process.stderr.write("Informe <slug> e --repo <path>.\n");
        return null;
    }

    const result: {
        slug: string;
        repo: string;
        nome?: string;
        ritmo?: string;
        reuniao?: string;
    } = { slug, repo };

    if (nome !== undefined) {
        result.nome = nome;
    }
    if (ritmo !== undefined) {
        result.ritmo = ritmo;
    }
    if (reuniao !== undefined) {
        result.reuniao = reuniao;
    }

    return result;
}

export async function run(args: string[]): Promise<number> {
    if (args.length === 0) {
        return renderTable();
    }

    const [sub, ...rest] = args;

    if (sub === "--help" || sub === "-h") {
        printUsage(process.stdout);
        return 0;
    }

    if (sub === "--json") {
        if (rest.length > 0) {
            process.stderr.write(`Argumento inesperado em "projetos --json": "${rest[0]}".\n`);
            printUsage(process.stderr);
            return 2;
        }
        return renderJson();
    }

    if (sub === "status") {
        if (rest.includes("--help") || rest.includes("-h")) {
            printUsage(process.stdout);
            return 0;
        }
        const [slug, status, ...sobra] = rest;
        if (slug === undefined || status === undefined || sobra.length > 0 || !isProjectStatus(status)) {
            printUsage(process.stderr);
            return 2;
        }
        if (getProject(slug) === null) {
            process.stderr.write(`Projeto "${slug}" não encontrado.\n`);
            return 1;
        }
        if (!mudarStatus(slug, status)) {
            process.stdout.write(`Projeto "${slug}" já estava ${status}.\n`);
            return 0;
        }
        const agora = new Date();
        atualizarSecoesDoPainel(agora);
        atualizarPainelSugestoes(agora);
        commitVault(`projeto(${slug}): status ${status}`);
        process.stdout.write(`Projeto "${slug}" agora está ${status}.\n`);
        return 0;
    }

    if (sub === "add") {
        if (rest.includes("--help") || rest.includes("-h")) {
            printUsage(process.stdout);
            return 0;
        }

        const parsed = parseAddArgs(rest);
        if (parsed === null) {
            printUsage(process.stderr);
            return 2;
        }

        const project = addProject(parsed);
        commitVault(`projeto: adiciona ${project.slug}`);
        process.stdout.write(`Projeto "${project.slug}" adicionado (${project.repo}).\n`);
        return 0;
    }

    process.stderr.write(`Subcomando desconhecido em "projetos": "${sub}".\n`);
    printUsage(process.stderr);
    return 2;
}
