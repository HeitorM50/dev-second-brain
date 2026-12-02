// Migra projetos reais (`dev-second-brain` e `grupo03`) e suas notas de `notes/<slug>/`
// para o vault central em `BRAIN_HOME` (padrão ~/second-brain).
//
// Uso:
//   npx tsx scripts/migrar.ts              # simulação: só mostra o que faria
//   npx tsx scripts/migrar.ts --aplicar    # aplica no vault central e faz commitVault
//
// `notes/taskflow/` não migra: permanece no vaults.json como dado de teste do eval.

import { copyFileSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { commitVault } from "../src/vault/git.js";
import { brainHome, projectDir } from "../src/vault/paths.js";
import { addProject, getProject } from "../src/vault/projects.js";

export type MigrationProjectSpec = {
    readonly slug: string;
    readonly repo: string;
    readonly fontes: readonly string[];
};

export const MIGRATION_PROJECTS: readonly MigrationProjectSpec[] = [
    {
        slug: "dev-second-brain",
        repo: "/home/heitor/Projects/dev-second-brain",
        fontes: ["/home/heitor/Projects/dev-second-brain/docs"],
    },
    {
        slug: "grupo03",
        repo: "/home/heitor/Projects/2026.1-Grupo03",
        fontes: ["/home/heitor/Projects/2026.1-Grupo03"],
    },
];

export type ProjectMigrationPlan = {
    slug: string;
    repo: string;
    fontes: string[];
    projectCreated: boolean;
    copiedFiles: string[];
    skippedFiles: string[];
};

export type MigrationReport = {
    aplicar: boolean;
    vaultHome: string;
    projects: ProjectMigrationPlan[];
    committed: boolean;
};

const REPO_ROOT = resolve(import.meta.dirname, "..");
const DEFAULT_NOTES_ROOT = join(REPO_ROOT, "notes");

function listSourceNotes(notesDir: string): string[] {
    if (!existsSync(notesDir)) {
        return [];
    }
    return readdirSync(notesDir, { withFileTypes: true })
        .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
        .map((entry) => entry.name)
        .sort();
}

export function runMigration(options: {
    aplicar: boolean;
    notesRoot?: string;
}): MigrationReport {
    const notesRoot = options.notesRoot ?? DEFAULT_NOTES_ROOT;
    const vaultHome = brainHome();
    const plans: ProjectMigrationPlan[] = [];

    for (const spec of MIGRATION_PROJECTS) {
        const exists = getProject(spec.slug) !== null;
        const dir = projectDir(spec.slug);
        const decisoesDir = join(dir, "decisoes");
        const sourceDir = join(notesRoot, spec.slug);
        const sourceFiles = listSourceNotes(sourceDir);

        const copiedFiles: string[] = [];
        const skippedFiles: string[] = [];

        if (options.aplicar) {
            if (!exists) {
                addProject({
                    slug: spec.slug,
                    repo: spec.repo,
                    fontes: [...spec.fontes],
                });
            }
            mkdirSync(decisoesDir, { recursive: true });
        }

        for (const filename of sourceFiles) {
            const destPath = join(decisoesDir, filename);
            if (existsSync(destPath)) {
                skippedFiles.push(filename);
                continue;
            }

            if (options.aplicar) {
                copyFileSync(join(sourceDir, filename), destPath);
            }
            copiedFiles.push(filename);
        }

        plans.push({
            slug: spec.slug,
            repo: spec.repo,
            fontes: [...spec.fontes],
            projectCreated: !exists,
            copiedFiles,
            skippedFiles,
        });
    }

    const committed = options.aplicar
        ? commitVault("migra: projetos e decisões de dev-second-brain e grupo03")
        : false;

    return {
        aplicar: options.aplicar,
        vaultHome,
        projects: plans,
        committed,
    };
}

export function formatMigrationReport(report: MigrationReport): string {
    const modeLabel = report.aplicar ? "APLICADO" : "SIMULAÇÃO (nada foi alterado)";
    const lines: string[] = [
        `Migração para vault central [${modeLabel}]`,
        `Vault: ${report.vaultHome}`,
        "",
    ];

    for (const plan of report.projects) {
        const projectStatus = plan.projectCreated
            ? report.aplicar
                ? "criado"
                : "seria criado"
            : "já existe (mantido)";
        lines.push(`Projeto "${plan.slug}": ${projectStatus}`);
        lines.push(`  repo: ${plan.repo}`);
        lines.push(`  fontes: ${plan.fontes.join(", ")}`);

        if (plan.copiedFiles.length === 0 && plan.skippedFiles.length === 0) {
            lines.push("  notas: nenhuma nota .md encontrada na origem");
        } else {
            const copyVerb = report.aplicar ? "copiadas" : "seriam copiadas";
            if (plan.copiedFiles.length > 0) {
                lines.push(`  notas ${copyVerb} (${plan.copiedFiles.length}):`);
                for (const file of plan.copiedFiles) {
                    lines.push(`    + projetos/${plan.slug}/decisoes/${file}`);
                }
            }
            if (plan.skippedFiles.length > 0) {
                lines.push(`  notas já existentes, mantidas (${plan.skippedFiles.length}):`);
                for (const file of plan.skippedFiles) {
                    lines.push(`    = projetos/${plan.slug}/decisoes/${file}`);
                }
            }
        }
        lines.push("");
    }

    lines.push("Observação: notes/taskflow/ não é migrado (permanece no vaults.json para o eval).");
    lines.push("Os arquivos originais em notes/ não são apagados.");

    if (report.aplicar) {
        lines.push(
            report.committed
                ? "Commit realizado no vault central."
                : "Nenhuma alteração pendente — nenhum commit novo criado.",
        );
    } else {
        lines.push("Rode com `--aplicar` para executar a migração de verdade.");
    }

    return `${lines.join("\n")}\n`;
}

function main(argv: string[]): number {
    let aplicar = false;
    for (const arg of argv) {
        if (arg === "--aplicar") {
            aplicar = true;
        } else if (arg === "--help" || arg === "-h") {
            process.stdout.write(
                "Uso: npx tsx scripts/migrar.ts [--aplicar]\n"
                + "Sem --aplicar, apenas mostra o que faria sem alterar o vault.\n",
            );
            return 0;
        } else {
            process.stderr.write(`Argumento desconhecido: "${arg}". Use --aplicar ou --help.\n`);
            return 2;
        }
    }

    const report = runMigration({ aplicar });
    process.stdout.write(formatMigrationReport(report));
    return 0;
}

const isEntrypoint =
    process.argv[1] !== undefined
    && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isEntrypoint) {
    process.exitCode = main(process.argv.slice(2));
}
