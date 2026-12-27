import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { formatYamlScalar, parseVaultFrontmatter } from "./frontmatter.js";
import { expandHome, isValidSlug, projectDir, projectsDir } from "./paths.js";
import { repoPrincipal } from "./repo-git.js";

export type ProjectStatus = "ativo" | "pausado" | "arquivado";

export type Project = {
    slug: string;
    nome: string;
    repo: string;
    fontes?: string[];
    status: ProjectStatus;
    ritmoDias: number;
    reuniao?: string;
    roadmapsRepo?: string;
    sincronizar: boolean;
};

const RITMO_MAP: Record<string, number> = {
    diario: 1,
    semanal: 7,
    quinzenal: 14,
    mensal: 30,
    // Projeto descoberto sozinho: registra log, estado e grafo, mas não cobra ritmo
    // (nunca "esfria") e não recebe sugestões semanais.
    livre: Number.POSITIVE_INFINITY,
};

const VALID_STATUSES = new Set<ProjectStatus>(["ativo", "pausado", "arquivado"]);

/** `true` quando o projeto não cobra ritmo (`ritmo: livre`). */
export function isRitmoLivre(project: Pick<Project, "ritmoDias">): boolean {
    return !Number.isFinite(project.ritmoDias);
}

/** Normaliza `ritmo` textual (`diario`, `semanal`, `quinzenal`, `mensal`, `livre`) ou numérico para dias. */
export function parseRitmoDias(raw: string): number {
    const normalized = raw
        .trim()
        .toLowerCase()
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "");

    const mapped = RITMO_MAP[normalized];
    if (mapped !== undefined) {
        return mapped;
    }

    if (/^\d+$/.test(normalized)) {
        const days = Number.parseInt(normalized, 10);
        if (Number.isFinite(days) && days > 0) {
            return days;
        }
    }

    throw new Error(
        `Ritmo inválido "${raw}": use diario, semanal, quinzenal, mensal, livre ou um número inteiro positivo de dias.`,
    );
}

/** Resolve realpath mesmo quando o caminho (ou subpastas finais dele) ainda não existe. */
function safeRealpath(targetPath: string): string {
    const abs = resolve(targetPath);
    if (existsSync(abs)) {
        return realpathSync(abs);
    }

    const tail: string[] = [];
    let current = abs;
    while (true) {
        const parent = dirname(current);
        if (parent === current) {
            return abs;
        }
        tail.unshift(current.slice(parent.length + (parent.endsWith(sep) ? 0 : 1)));
        current = parent;
        if (existsSync(current)) {
            return join(realpathSync(current), ...tail);
        }
    }
}

function asString(value: string | string[] | undefined): string | undefined {
    if (typeof value === "string") {
        const trimmed = value.trim();
        return trimmed.length > 0 ? trimmed : undefined;
    }
    return undefined;
}

function asStringList(value: string | string[] | undefined): string[] | undefined {
    if (value === undefined) {
        return undefined;
    }
    const rawItems = Array.isArray(value) ? value : [value];
    const expanded = Array.from(
        new Set(
            rawItems
                .map((item) => item.trim())
                .filter((item) => item.length > 0)
                .map((item) => expandHome(item)),
        ),
    );
    return expanded.length > 0 ? expanded : undefined;
}

function parseProjectFile(slug: string, filePath: string): Project {
    const content = readFileSync(filePath, "utf-8");
    const { fields } = parseVaultFrontmatter(content);

    const rawRepo = asString(fields["repo"]);
    if (rawRepo === undefined) {
        throw new Error(`Projeto "${slug}" sem campo obrigatório "repo" em ${filePath}.`);
    }

    const nome = asString(fields["nome"]) ?? slug;

    const rawStatus = (asString(fields["status"]) ?? "ativo").toLowerCase();
    if (!VALID_STATUSES.has(rawStatus as ProjectStatus)) {
        throw new Error(
            `Status inválido "${rawStatus}" em ${filePath}: use ativo, pausado ou arquivado.`,
        );
    }
    const status = rawStatus as ProjectStatus;

    const rawRitmo = asString(fields["ritmo"]) ?? "semanal";
    const ritmoDias = parseRitmoDias(rawRitmo);

    const rawSincronizar = asString(fields["sincronizar"]);
    const sincronizar =
        rawSincronizar === undefined ? true : rawSincronizar.toLowerCase() !== "false";

    const rawReuniao = asString(fields["reuniao"]);
    const rawRoadmapsRepo = asString(fields["roadmaps_repo"]);
    const fontes = asStringList(fields["fontes"]);

    const project: Project = {
        slug,
        nome,
        repo: expandHome(rawRepo),
        status,
        ritmoDias,
        sincronizar,
    };

    if (fontes !== undefined) {
        project.fontes = fontes;
    }

    if (rawReuniao !== undefined) {
        project.reuniao = rawReuniao.toLowerCase();
    }

    if (rawRoadmapsRepo !== undefined) {
        project.roadmapsRepo = expandHome(rawRoadmapsRepo);
    }

    return project;
}

/** Lê um projeto pelo slug em `projetos/<slug>/projeto.md`. Retorna `null` se não existir. */
export function getProject(slug: string): Project | null {
    const dir = projectDir(slug);
    const filePath = join(dir, "projeto.md");
    if (!existsSync(filePath)) {
        return null;
    }
    return parseProjectFile(slug, filePath);
}

/** `projeto.md` que existe mas não pôde ser lido (ritmo ou status errado, sem `repo`…). */
export type ProjetoInvalido = { slug: string; arquivo: string; motivo: string };

/** Lê todos os `projeto.md`, separando os que têm erro para um só não derrubar os outros. */
function lerProjetos(): { validos: Project[]; invalidos: ProjetoInvalido[] } {
    const validos: Project[] = [];
    const invalidos: ProjetoInvalido[] = [];

    const base = projectsDir();
    if (!existsSync(base)) {
        return { validos, invalidos };
    }

    for (const entry of readdirSync(base, { withFileTypes: true })) {
        if (!entry.isDirectory() || !isValidSlug(entry.name)) {
            continue;
        }
        try {
            const project = getProject(entry.name);
            if (project !== null) {
                validos.push(project);
            }
        } catch (error) {
            invalidos.push({
                slug: entry.name,
                arquivo: join(projectDir(entry.name), "projeto.md"),
                motivo: error instanceof Error ? error.message : String(error),
            });
        }
    }

    validos.sort((a, b) => a.slug.localeCompare(b.slug));
    invalidos.sort((a, b) => a.slug.localeCompare(b.slug));
    return { validos, invalidos };
}

/**
 * Lista os projetos registrados em `projetos/<slug>/projeto.md`, ordenados por slug.
 * Projeto inválido é pulado com aviso em stderr (stdout é o canal do MCP). Quem for
 * tratar "não está na lista" como "não existe" deve consultar `projetosInvalidos`.
 */
export function listProjects(): Project[] {
    const { validos, invalidos } = lerProjetos();
    for (const { slug, arquivo, motivo } of invalidos) {
        console.error(`[aviso] projeto "${slug}" ignorado (${arquivo}): ${motivo}`);
    }
    return validos;
}

/** Projetos que `listProjects` pula, ordenados por slug. Não avisa em stderr. */
export function projetosInvalidos(): ProjetoInvalido[] {
    return lerProjetos().invalidos;
}

export function isProjectStatus(valor: string): valor is ProjectStatus {
    return VALID_STATUSES.has(valor as ProjectStatus);
}

/**
 * Troca só a linha `status` do `projeto.md`; o resto do arquivo fica byte a byte igual.
 * Devolve `false` se o projeto já estava assim.
 */
export function mudarStatus(slug: string, status: ProjectStatus): boolean {
    const project = getProject(slug);
    if (project === null) {
        throw new Error(`Projeto "${slug}" não encontrado.`);
    }
    if (project.status === status) {
        return false;
    }
    const filePath = join(projectDir(slug), "projeto.md");
    const content = readFileSync(filePath, "utf-8");
    // O parser exige o frontmatter no começo do arquivo; sem a linha `status`, ela entra logo depois do `---`.
    const fim = content.indexOf("\n---", 3);
    const topo = content.slice(0, fim);
    const linha = /^([ \t]*status[ \t]*:)[^\r\n]*/im;
    const novoTopo = linha.test(topo)
        ? topo.replace(linha, `$1 ${status}`)
        : topo.replace(/^(\uFEFF?---[^\r\n]*)(\r?\n)/, `$1$2status: ${status}$2`);
    const tmp = `${filePath}.${process.pid}.tmp`;
    writeFileSync(tmp, novoTopo + content.slice(fim), "utf-8");
    renameSync(tmp, filePath);
    if (getProject(slug)?.status !== status) {
        writeFileSync(filePath, content, "utf-8");
        throw new Error(`Não consegui trocar o status em ${filePath}; o arquivo ficou como estava.`);
    }
    return true;
}

function isPathInside(candidate: string, base: string): boolean {
    if (candidate === base) {
        return true;
    }
    const prefix = base.endsWith(sep) ? base : `${base}${sep}`;
    return candidate.startsWith(prefix);
}

/**
 * Casa `dir` (realpath) com o `repo` dos projetos registrados.
 * Aceita subpastas e worktrees cujo caminho começa pelo repo; vence o prefixo mais longo.
 */
export function projectForPath(dir: string): Project | null {
    const direto = projectForResolvedPath(safeRealpath(expandHome(dir)));
    if (direto !== null) {
        return direto;
    }
    // Worktree fora da pasta do repo (ex.: ~/orca/workspaces/<Repo>/<branch>): o git
    // diz qual é o repo principal, e o projeto é o desse repo.
    const principal = repoPrincipal(expandHome(dir));
    return principal !== null ? projectForResolvedPath(safeRealpath(principal)) : null;
}

function projectForResolvedPath(resolvedDir: string): Project | null {
    let best: { project: Project; prefixLen: number } | null = null;

    for (const project of listProjects()) {
        const resolvedRepo = safeRealpath(project.repo);
        if (!isPathInside(resolvedDir, resolvedRepo)) {
            continue;
        }
        if (best === null || resolvedRepo.length > best.prefixLen) {
            best = { project, prefixLen: resolvedRepo.length };
        }
    }

    return best?.project ?? null;
}

function buildProjetoMarkdown(
    project: Project,
    ritmoLabel: string,
): string {
    const lines = [
        "---",
        `nome: ${formatYamlScalar(project.nome)}`,
        `repo: ${formatYamlScalar(project.repo)}`,
    ];

    if (project.fontes !== undefined && project.fontes.length > 0) {
        lines.push(`fontes: [${project.fontes.map(formatYamlScalar).join(", ")}]`);
    }

    lines.push(`status: ${project.status}`, `ritmo: ${formatYamlScalar(ritmoLabel)}`);

    if (project.reuniao !== undefined) {
        lines.push(`reuniao: ${formatYamlScalar(project.reuniao)}`);
    }

    if (project.roadmapsRepo !== undefined) {
        lines.push(`roadmaps_repo: ${formatYamlScalar(project.roadmapsRepo)}`);
    }

    lines.push(`sincronizar: ${project.sincronizar ? "true" : "false"}`);
    lines.push("---", "", `# ${project.nome}`, "");
    return lines.join("\n");
}

export function buildEstadoModelo(nome: string): string {
    return [
        `# Estado — ${nome}`,
        "",
        "## Onde parei",
        "- Projeto recém-registrado.",
        "",
        "## Próximo passo",
        "- Definir o primeiro foco de trabalho.",
        "",
        "## Em aberto",
        "- (nenhum item registrado)",
        "",
    ].join("\n");
}

/**
 * Registra um novo projeto criando `projetos/<slug>/projeto.md` e `estado.md` vazio-modelo.
 * Lança erro se o slug for inválido ou o projeto já existir.
 */
export function addProject(input: {
    slug: string;
    nome?: string | undefined;
    repo: string;
    fontes?: string[] | undefined;
    ritmo?: string | undefined;
    reuniao?: string | undefined;
    roadmapsRepo?: string | undefined;
}): Project {
    const dir = projectDir(input.slug);
    const projetoPath = join(dir, "projeto.md");
    if (existsSync(projetoPath)) {
        throw new Error(`Projeto "${input.slug}" já existe em ${projetoPath}.`);
    }

    const rawRepo = input.repo.trim();
    if (rawRepo.length === 0) {
        throw new Error("Campo obrigatório \"repo\" não pode ser vazio.");
    }

    const ritmoInput = input.ritmo?.trim() || "semanal";
    const ritmoDias = parseRitmoDias(ritmoInput);

    const nome = input.nome?.trim() || input.slug;
    const repo = expandHome(rawRepo);
    const fontes = asStringList(input.fontes);
    const rawReuniao = input.reuniao?.trim();
    const rawRoadmapsRepo = input.roadmapsRepo?.trim();

    const project: Project = {
        slug: input.slug,
        nome,
        repo,
        status: "ativo",
        ritmoDias,
        sincronizar: true,
    };

    if (fontes !== undefined) {
        project.fontes = fontes;
    }

    if (rawReuniao !== undefined && rawReuniao.length > 0) {
        project.reuniao = rawReuniao.toLowerCase();
    }

    if (rawRoadmapsRepo !== undefined && rawRoadmapsRepo.length > 0) {
        project.roadmapsRepo = expandHome(rawRoadmapsRepo);
    }

    mkdirSync(dir, { recursive: true });
    writeFileSync(projetoPath, buildProjetoMarkdown(project, ritmoInput), "utf-8");

    const estadoPath = join(dir, "estado.md");
    if (!existsSync(estadoPath)) {
        writeFileSync(estadoPath, buildEstadoModelo(project.nome), "utf-8");
    }

    return project;
}
