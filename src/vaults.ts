// Registro de vaults: quais pastas alimentam cada projeto.
//
// As notas NÃO precisam morar dentro deste repositório. Um vault pode apontar para
// a pasta de documentação de outro projeto, indexando-a onde ela já está — sem cópia
// e sem risco de a cópia envelhecer.

import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, isAbsolute, join, relative, resolve } from "node:path";

import { expandHome, projectDir } from "./vault/paths.js";
import { listProjects, projetosInvalidos } from "./vault/projects.js";

export type VaultConfig = {
    /** Pastas que alimentam este vault. Relativas à raiz do projeto ou absolutas. */
    sources: string[];
    /** Trechos de caminho a ignorar, ex.: ["changelog", "api-reference"]. */
    exclude?: string[];
    /**
     * Onda notas novas são criadas por `save_note`. Precisa ser declarada: sem isto,
     * uma anotação pessoal poderia acabar dentro do repositório de trabalho de um
     * cliente. Deve ser uma das `sources`, para a nota ficar indexada.
     */
    writeTo?: string;
};

type VaultsFile = {
    vaults: Record<string, VaultConfig>;
};

/** Pastas nunca indexadas, independentemente da configuração. */
const ALWAYS_SKIP = new Set([".git", ".brain", "node_modules", "dist", "build", ".next", "data"]);

const PROJECT_ROOT = join(import.meta.dirname, "..");
const CONFIG_PATH = join(PROJECT_ROOT, "vaults.json");

function loadVaultsFile(): Record<string, VaultConfig> {
    if (!existsSync(CONFIG_PATH)) {
        return {};
    }
    const parsed = JSON.parse(readFileSync(CONFIG_PATH, "utf-8")) as VaultsFile;
    return parsed.vaults ?? {};
}

/**
 * Devolve a união dos projetos do vault central com os vaults declarados em `vaults.json`.
 * Em caso de conflito de nome, o projeto do vault central vence — mesmo inválido: aí o
 * nome fica de fora, para a entrada antiga do `vaults.json` não voltar a valer e as
 * notas não irem parar na pasta errada.
 */
export function loadVaultConfig(): Record<string, VaultConfig> {
    const merged: Record<string, VaultConfig> = { ...loadVaultsFile() };

    for (const project of listProjects()) {
        const dir = projectDir(project.slug);
        const extraSources = project.fontes ?? [];
        const sources = Array.from(new Set([dir, ...extraSources]));
        merged[project.slug] = {
            sources,
            exclude: ["log/", ".brain/"],
            writeTo: join(dir, "decisoes"),
        };
    }

    for (const { slug } of projetosInvalidos()) {
        delete merged[slug];
    }

    return merged;
}

/** Regrava vaults.json preservando o comentário do topo, se houver. */
export function saveVaultConfig(vaults: Record<string, VaultConfig>): void {
    const existing = existsSync(CONFIG_PATH)
        ? (JSON.parse(readFileSync(CONFIG_PATH, "utf-8")) as VaultsFile & { _comment?: string })
        : undefined;

    const file: Record<string, unknown> = {};
    if (existing?._comment !== undefined) {
        file["_comment"] = existing._comment;
    }
    file["vaults"] = vaults;

    writeFileSync(CONFIG_PATH, `${JSON.stringify(file, null, 2)}\n`, "utf-8");
}

/** Caminho absoluto da pasta padrão de anotações privadas de um vault. */
export function privateNotesDir(vault: string): string {
    return join(PROJECT_ROOT, "notes", vault);
}

/** Caminhos configurados são relativos à raiz do projeto, salvo absolutos ou com `~`. */
function resolveSource(source: string): string {
    if (source === "~" || source.startsWith("~/")) {
        return expandHome(source);
    }
    return isAbsolute(source) ? source : resolve(PROJECT_ROOT, source);
}

/**
 * Pasta onde novas notas do vault devem ser criadas, já resolvida para caminho
 * absoluto. Devolve null quando o vault não declara `writeTo` — nesse caso a
 * escrita é recusada, em vez de escolher uma pasta por conta própria.
 */
export function resolveWriteDir(config: VaultConfig): string | null {
    if (config.writeTo === undefined) {
        return null;
    }
    return resolveSource(config.writeTo);
}

export type MarkdownFile = {
    /** Caminho absoluto, para leitura. */
    path: string;
    /** Caminho legível usado como citação da fonte, ex.: "adr/0003-banco.md". */
    label: string;
};

/**
 * Padrões terminados em `/` casam diretórios específicos (ex.: `log/` exclui a pasta `log/`
 * sem bloquear arquivos como `tecnologia.md`). Padrões sem `/` mantêm busca por trecho.
 */
function matchesExclude(label: string, isDirectory: boolean, pattern: string): boolean {
    const normalizedLabel = label.replace(/\\/g, "/");
    const normalizedPattern = pattern.replace(/\\/g, "/");
    if (normalizedPattern.endsWith("/")) {
        const dirPattern = normalizedPattern.slice(0, -1);
        if (dirPattern.length === 0) {
            return false;
        }
        if (isDirectory && (normalizedLabel === dirPattern || normalizedLabel.endsWith(`/${dirPattern}`))) {
            return true;
        }
        return normalizedLabel.startsWith(`${dirPattern}/`) || normalizedLabel.includes(`/${dirPattern}/`);
    }
    return normalizedLabel.includes(normalizedPattern);
}

/** Percorre uma pasta recursivamente coletando arquivos .md. */
function walkMarkdown(dir: string, rootForLabel: string, exclude: string[]): MarkdownFile[] {
    const found: MarkdownFile[] = [];

    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (ALWAYS_SKIP.has(entry.name) || entry.name.startsWith(".")) {
            continue;
        }

        const fullPath = join(dir, entry.name);
        const label = relative(rootForLabel, fullPath);

        if (exclude.some((pattern) => matchesExclude(label, entry.isDirectory(), pattern))) {
            continue;
        }

        if (entry.isDirectory()) {
            found.push(...walkMarkdown(fullPath, rootForLabel, exclude));
        } else if (entry.isFile() && entry.name.endsWith(".md")) {
            found.push({ path: fullPath, label });
        }
    }

    return found;
}

/**
 * Todos os arquivos markdown que alimentam um vault, de todas as suas fontes.
 * Fontes inexistentes são avisadas em stderr e ignoradas — um projeto pode ter
 * sido movido ou apagado sem que isso derrube a indexação dos demais.
 */
export function listVaultFiles(vault: string, config: VaultConfig): MarkdownFile[] {
    const exclude = config.exclude ?? [];

    // Coleta por fonte, rotulando relativo à própria fonte — o caminho mais curto
    // e legível possível para a citação.
    const perSource: { dirName: string; files: MarkdownFile[] }[] = [];

    for (const source of config.sources) {
        const dir = resolveSource(source);

        if (!existsSync(dir) || !statSync(dir).isDirectory()) {
            console.error(`[aviso] vault "${vault}": fonte não encontrada — ${dir}`);
            continue;
        }

        perSource.push({ dirName: basename(dir), files: walkMarkdown(dir, dir, exclude) });
    }

    // Só desempata quando precisa: um rótulo que aparece em mais de uma fonte
    // (dois README.md, por exemplo) ganha o nome da pasta de origem como prefixo.
    const labelCount = new Map<string, number>();
    for (const source of perSource) {
        for (const file of source.files) {
            labelCount.set(file.label, (labelCount.get(file.label) ?? 0) + 1);
        }
    }

    const files: MarkdownFile[] = [];
    for (const source of perSource) {
        for (const file of source.files) {
            const isAmbiguous = (labelCount.get(file.label) ?? 0) > 1;
            files.push({
                path: file.path,
                label: isAmbiguous ? join(source.dirName, file.label) : file.label,
            });
        }
    }

    return files.sort((a, b) => a.label.localeCompare(b.label));
}
