// Camada de wiki: páginas de síntese por tema, compiladas por LLM a partir das notas.
//
// Por que existe: a busca por trechos (RAG) responde bem "por que escolhemos X?", mas
// mal "como evoluiu a busca?" — a resposta está espalhada em várias notas e nenhum
// trecho sozinho a contém. Uma página por tema, que CITA as notas de origem, cobre
// esse tipo de pergunta.
//
// Regra central: as notas (decisoes/, aprendizados/) são a fonte da verdade; o wiki é
// derivado, regerado inteiro e nunca editado à mão. Por isso a pasta wiki/ fica FORA
// da entrada — senão a síntese passaria a se alimentar da própria síntese.
//
// Fluxo (mesmo padrão dos jobs headless: o LLM não tem tools, só lê stdin e devolve JSON):
//   brain wiki contexto <slug>  →  claude -p  →  brain wiki gravar <slug>

import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

import { parseFrontmatter } from "../frontmatter.js";
import { extractLinks, noteKey } from "../links.js";
import { parseVaultFrontmatter } from "./frontmatter.js";
import { projectDir } from "./paths.js";
// TODO: gravarAtomico mora em reels.ts mas é genérico; mover para um util comum.
import { gravarAtomico } from "./reels.js";

/** Pastas do projeto que alimentam o wiki. Ordem = ordem de saída. */
const SOURCE_DIRS = [
    { dir: "decisoes", tipo: "decisao" },
    { dir: "aprendizados", tipo: "aprendizado" },
] as const;

export const WIKI_DIR = "wiki";
export const WIKI_INDEX = "index.md";

/** Rodapé que `garantirLinksDeProjeto` acrescenta a toda nota — ruído para o LLM. */
const PROJECT_FOOTER = /\n---\nProjeto: \[\[[^\]]*\]\]\s*$/;

export type WikiSourceNote = {
    /** Chave usada nos links: `[[<key>]]` (ver noteKey em src/links.ts). */
    key: string;
    tipo: "decisao" | "aprendizado";
    titulo: string;
    data?: string | undefined;
    /** "superseded" = decisão revista; a síntese deve tratá-la como histórico. */
    status?: string | undefined;
    corpo: string;
};

export type WikiContext = {
    projeto: string;
    /** Impressão digital das fontes; muda se qualquer nota mudar. */
    hashFontes: string;
    /** Hash da última compilação (frontmatter do wiki/index.md), se houver. */
    hashAnterior: string | null;
    /** true quando nada mudou desde a última compilação — dá para pular o LLM. */
    emDia: boolean;
    /** Slugs de tema já existentes: o LLM deve reaproveitá-los (links estáveis). */
    temasExistentes: string[];
    notas: WikiSourceNote[];
};

function firstHeading(body: string): string | null {
    const match = /^#\s+(.+)$/m.exec(body);
    return match?.[1]?.trim() ?? null;
}

/**
 * Lê as notas-fonte de um projeto, já limpas para o LLM. A ordem é estável
 * (pasta, depois nome do arquivo) para o hash não depender da ordem do readdir.
 */
export function readWikiSources(slug: string): {
    notas: WikiSourceNote[];
    hashFontes: string;
    /** chave → caminho relativo ao projeto, sem .md (ex.: "decisoes/usar-x"). */
    paths: Map<string, string>;
} {
    const root = projectDir(slug);
    const hash = createHash("sha256");
    const notas: WikiSourceNote[] = [];
    const paths = new Map<string, string>();

    for (const { dir, tipo } of SOURCE_DIRS) {
        const full = join(root, dir);
        if (!existsSync(full)) {
            continue;
        }

        const files = readdirSync(full)
            .filter((name) => name.endsWith(".md"))
            .sort((a, b) => a.localeCompare(b));

        for (const name of files) {
            const raw = readFileSync(join(full, name), "utf-8");

            // O hash usa o arquivo CRU: mudar só o status no frontmatter também conta.
            // O separador \0 impede que "a"+"bc" e "ab"+"c" gerem o mesmo hash.
            hash.update(`${dir}/${name}\0${raw}\0`);

            const { meta, body } = parseFrontmatter(raw);
            const corpo = body.replace(PROJECT_FOOTER, "").trim();

            const key = noteKey(name);
            paths.set(key, `${dir}/${name.replace(/\.md$/, "")}`);
            notas.push({
                key,
                tipo,
                titulo: firstHeading(corpo) ?? name.replace(/\.md$/, ""),
                data: meta.date,
                status: meta.status,
                corpo,
            });
        }
    }

    return { notas, hashFontes: hash.digest("hex"), paths };
}

/** Temas já gerados e o hash da última compilação, lidos de wiki/. */
function readExistingWiki(slug: string): { temas: string[]; hashAnterior: string | null } {
    const wikiDir = join(projectDir(slug), WIKI_DIR);
    if (!existsSync(wikiDir)) {
        return { temas: [], hashAnterior: null };
    }

    const temas = readdirSync(wikiDir)
        .filter((name) => name.endsWith(".md") && name !== WIKI_INDEX)
        .map((name) => name.replace(/\.md$/, ""))
        .sort();

    let hashAnterior: string | null = null;
    const indexPath = join(wikiDir, WIKI_INDEX);
    if (existsSync(indexPath)) {
        const value = parseVaultFrontmatter(readFileSync(indexPath, "utf-8")).fields["hash_fontes"];
        hashAnterior = typeof value === "string" && value.length > 0 ? value : null;
    }

    return { temas, hashAnterior };
}

/** Tudo que o LLM precisa para compilar o wiki de um projeto. Não chama LLM. */
export function buildWikiContext(slug: string): WikiContext {
    const { notas, hashFontes } = readWikiSources(slug);
    const { temas, hashAnterior } = readExistingWiki(slug);

    return {
        projeto: slug,
        hashFontes,
        hashAnterior,
        emDia: hashAnterior === hashFontes,
        temasExistentes: temas,
        notas,
    };
}

// ---------------------------------------------------------------------------
// Gravação: o porteiro. O LLM é probabilístico e o job roda sem ninguém olhando,
// então nada do que ele devolve entra no vault sem passar por aqui.
// ---------------------------------------------------------------------------

const TEMA_PATTERN = /^[a-z0-9-]{1,60}$/;

/** Página já validada, com as fontes DERIVADAS do corpo (não as que o LLM declarou). */
export type WikiPage = { tema: string; titulo: string; corpo: string; fontes: string[] };

export type WikiRejection = { tema: string; motivos: string[] };

export type WikiValidation = { validas: WikiPage[]; rejeitadas: WikiRejection[] };

/** Wikilink com o alvo capturado — o mesmo formato que src/links.ts reconhece. */
const WIKILINK_TARGET = /\[\[([^\]|#]+)((?:[#|][^\]]*)?)\]\]/g;

function isStringArray(value: unknown): value is string[] {
    return Array.isArray(value) && value.every((item) => typeof item === "string");
}

/**
 * Valida a resposta do LLM contra as chaves que existem de verdade.
 * Página com qualquer problema é REJEITADA inteira, com os motivos — consertar
 * (ex.: apagar um link inventado) deixaria uma afirmação sem fonte.
 */
export function validateWikiPages(input: unknown, keys: ReadonlySet<string>): WikiValidation {
    if (!Array.isArray(input)) {
        return { validas: [], rejeitadas: [{ tema: "(resposta)", motivos: ["não é um array"] }] };
    }

    const validas: WikiPage[] = [];
    const rejeitadas: WikiRejection[] = [];
    const vistos = new Set<string>();

    input.forEach((item: unknown, position) => {
        const raw = (typeof item === "object" && item !== null ? item : {}) as Record<string, unknown>;
        const tema = typeof raw["tema"] === "string" ? raw["tema"] : `(item ${position + 1})`;
        const motivos: string[] = [];

        if (!TEMA_PATTERN.test(tema)) {
            motivos.push("tema não é um slug [a-z0-9-]");
        } else if (tema === "index") {
            motivos.push('"index" é reservado para o índice do wiki');
        } else if (vistos.has(tema)) {
            motivos.push("tema repetido");
        }

        const titulo = typeof raw["titulo"] === "string" ? raw["titulo"].trim() : "";
        const corpo = typeof raw["corpo"] === "string" ? raw["corpo"].trim() : "";
        if (titulo.length === 0) motivos.push("sem título");
        if (corpo.length === 0) motivos.push("corpo vazio");
        if (/^#\s/m.test(corpo)) motivos.push("corpo tem título H1 (o título vem do campo titulo)");
        if (raw["fontes"] !== undefined && !isStringArray(raw["fontes"])) {
            motivos.push("fontes não é lista de strings");
        }

        // As fontes são as notas citadas no corpo: é o que o leitor vê.
        const citadas = extractLinks(corpo);
        const inventadas = citadas.filter((key) => !keys.has(key));
        if (inventadas.length > 0) {
            motivos.push(`cita nota inexistente: ${inventadas.map((k) => `[[${k}]]`).join(", ")}`);
        }
        if (citadas.length === 0 && corpo.length > 0) {
            motivos.push("nenhuma citação [[nota]]");
        }

        if (motivos.length > 0) {
            rejeitadas.push({ tema, motivos });
            return;
        }
        vistos.add(tema);
        validas.push({ tema, titulo, corpo, fontes: citadas });
    });

    return { validas, rejeitadas };
}

/**
 * `[[chave]]` → `[[projetos/<slug>/decisoes/chave|chave]]`. Nomes de nota se
 * repetem entre projetos; com o caminho completo o Obsidian abre a nota certa.
 * Links que já têm caminho ou texto próprio são preservados.
 */
export function qualifyLinks(corpo: string, slug: string, paths: ReadonlyMap<string, string>): string {
    return corpo.replace(WIKILINK_TARGET, (whole, target: string, rest: string) => {
        if (target.includes("/") || rest.length > 0) {
            return whole;
        }
        const relative = paths.get(noteKey(target));
        return relative === undefined ? whole : `[[projetos/${slug}/${relative}|${target.trim()}]]`;
    });
}

const AVISO_GERADO =
    "> Síntese gerada automaticamente a partir das notas do projeto. Não edite à mão: a "
    + "próxima compilação sobrescreve. A fonte da verdade são as notas citadas.";

function renderPage(slug: string, page: WikiPage, today: string, paths: ReadonlyMap<string, string>): string {
    return [
        "---",
        "tipo: wiki",
        `projeto: ${slug}`,
        `data: ${today}`,
        `fontes: [${page.fontes.join(", ")}]`,
        "---",
        "",
        `# ${page.titulo}`,
        "",
        AVISO_GERADO,
        "",
        qualifyLinks(page.corpo, slug, paths),
        "",
    ].join("\n");
}

function renderIndex(slug: string, pages: WikiPage[], today: string, hash: string): string {
    const linhas = [...pages]
        .sort((a, b) => a.titulo.localeCompare(b.titulo))
        .map((p) => `- [[projetos/${slug}/${WIKI_DIR}/${p.tema}|${p.titulo}]] — ${p.fontes.length} nota(s)`);
    return [
        "---",
        "tipo: wiki",
        `projeto: ${slug}`,
        `data: ${today}`,
        `hash_fontes: ${hash}`,
        "---",
        "",
        "# Wiki",
        "",
        AVISO_GERADO,
        "",
        ...linhas,
        "",
    ].join("\n");
}

export type WikiWriteResult = {
    gravadas: string[];
    removidas: string[];
    rejeitadas: WikiRejection[];
    /** true só quando a compilação veio 100% válida e o hash novo foi carimbado. */
    completa: boolean;
};

/**
 * Valida e grava o wiki de um projeto. NÃO faz commit — quem chama decide.
 *
 * - Nenhuma página válida → nada é tocado.
 * - Alguma rejeitada → grava as válidas, mas mantém o hash antigo (a próxima
 *   execução tenta de novo) e não apaga temas antigos (podiam ser justamente
 *   os rejeitados).
 * - Tudo válido → grava, apaga temas que sumiram e carimba o hash novo.
 *
 * O hash é recalculado aqui. Se uma nota mudar entre o `contexto` e o `gravar`,
 * o carimbo fica "adiantado" por uma rodada — risco aceito: link para nota que
 * sumiu já é barrado pela validação.
 */
export function writeWiki(slug: string, input: unknown, today: string): WikiWriteResult {
    const { notas, hashFontes, paths } = readWikiSources(slug);
    const { validas, rejeitadas } = validateWikiPages(input, new Set(notas.map((n) => n.key)));

    if (validas.length === 0) {
        return { gravadas: [], removidas: [], rejeitadas, completa: false };
    }

    const wikiDir = join(projectDir(slug), WIKI_DIR);
    for (const page of validas) {
        gravarAtomico(join(wikiDir, `${page.tema}.md`), renderPage(slug, page, today, paths));
    }

    const completa = rejeitadas.length === 0;
    const removidas: string[] = [];
    if (completa) {
        const novos = new Set(validas.map((p) => p.tema));
        for (const tema of readExistingWiki(slug).temas) {
            if (!novos.has(tema)) {
                rmSync(join(wikiDir, `${tema}.md`));
                removidas.push(tema);
            }
        }
    }

    // Índice: lista as páginas que existem agora; o hash só avança se completa.
    const { hashAnterior } = readExistingWiki(slug);
    const hashIndice = completa ? hashFontes : (hashAnterior ?? "pendente");
    const atuais = readExistingWiki(slug).temas.map((tema) => {
        const nova = validas.find((p) => p.tema === tema);
        if (nova !== undefined) return nova;
        // Tema antigo mantido: título vem do H1 da página.
        const texto = readFileSync(join(wikiDir, `${tema}.md`), "utf-8");
        const { body } = parseFrontmatter(texto);
        return { tema, titulo: firstHeading(body) ?? tema, corpo: "", fontes: extractLinks(body) };
    });
    gravarAtomico(join(wikiDir, WIKI_INDEX), renderIndex(slug, atuais, today, hashIndice));

    return { gravadas: validas.map((p) => p.tema), removidas, rejeitadas, completa };
}
