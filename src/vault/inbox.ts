// Caixa de entrada remota: um repositório git (ex.: brain-inbox no GitHub) em que
// fontes externas, como o Claude Duet, só CRIAM arquivos, um por ideia, dentro da
// pasta da fonte (`duet/AAAA-MM-DD-HHMM-<slug>.md`).
//
// Por que um repo à parte e não o vault: o vault não tem remote e sincroniza pelo
// Dropbox; pôr o vault inteiro no GitHub exporia pendências e logs e criaria dois
// sincronizadores brigando pelos mesmos arquivos. Aqui o motor só LÊ o clone e
// trata cada arquivo como mais uma linha da caixa (caixa.ts); quem grava no vault
// continua sendo o `brain caixa aplicar`.

import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { recordHealth } from "../health.js";
import { parseVaultFrontmatter } from "./frontmatter.js";
import { expandHome, internalDir } from "./paths.js";

export type ArquivoInbox = {
    /** Pasta da fonte (ex.: "duet"). */
    origem: string;
    /** Caminho relativo ao clone (ex.: "duet/2026-12-14-1530-ideia.md"). */
    arquivo: string;
    texto: string;
    /** "AAAA-MM-DD HH:MM" tirado do nome do arquivo, ou null. */
    quando: string | null;
    /** Dicas opcionais do frontmatter, repassadas ao classificador. */
    projeto?: string;
    prazo?: string;
};

export type ResultadoSincronizacao =
    | { status: "desligada" }
    | { status: "ok"; detalhe: string }
    | { status: "falhou"; detalhe: string };

const NOME_ARQUIVO_RE = /^(\d{4}-\d{2}-\d{2})-(\d{2})(\d{2})(?:-.*)?\.md$/;
// Um arquivo de ideia é curto. Algo muito maior é engano (ou abuso) e fica de fora.
const TAMANHO_MAXIMO = 64 * 1024;
const GIT_TIMEOUT_MS = 30_000;

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Pasta do clone, lida do campo `inbox` de `<BRAIN_HOME>/.brain/config.json`.
 * `null` quando não configurado: a caixa remota fica desligada e nada muda.
 * Fica na config do vault (e não no código) porque o repo do código é público.
 */
export function inboxDir(): string | null {
    const file = join(internalDir(), "config.json");
    if (!existsSync(file)) {
        return null;
    }
    try {
        const parsed = JSON.parse(readFileSync(file, "utf-8")) as unknown;
        if (!isPlainObject(parsed) || typeof parsed["inbox"] !== "string") {
            return null;
        }
        const valor = parsed["inbox"].trim();
        return valor.length > 0 ? expandHome(valor) : null;
    } catch {
        return null;
    }
}

/**
 * `git pull --ff-only` no clone. Só avança (fast-forward): como o motor nunca
 * escreve no clone, qualquer coisa diferente disso é problema a investigar, não a
 * mesclar sozinho. A falha vai para a seção Saúde e não impede a caixa de rodar
 * com o que já estava baixado.
 */
export function sincronizarInbox(): ResultadoSincronizacao {
    const dir = inboxDir();
    if (dir === null) {
        return { status: "desligada" };
    }
    if (!existsSync(join(dir, ".git"))) {
        const detalhe = `${dir} não é um clone git (rode git clone do brain-inbox nessa pasta).`;
        recordHealth("inbox", false, detalhe);
        return { status: "falhou", detalhe };
    }
    try {
        execFileSync("git", ["-C", dir, "pull", "--ff-only", "--quiet"], {
            encoding: "utf-8",
            stdio: ["ignore", "pipe", "pipe"],
            timeout: GIT_TIMEOUT_MS,
        });
        const detalhe = `${lerArquivosInbox().length} arquivo(s) no clone`;
        recordHealth("inbox", true, detalhe);
        return { status: "ok", detalhe };
    } catch (error) {
        const err = error as { stderr?: string; message?: string };
        const detalhe = (err.stderr ?? err.message ?? String(error)).trim() || "git pull falhou";
        recordHealth("inbox", false, detalhe);
        return { status: "falhou", detalhe };
    }
}

/**
 * Lê todos os arquivos `.md` das pastas de fonte do clone (uma pasta por fonte,
 * ignorando as ocultas, como `.git`). Não faz rede: usa o que o último
 * `sincronizarInbox` baixou.
 */
export function lerArquivosInbox(dir: string | null = inboxDir()): ArquivoInbox[] {
    if (dir === null || !existsSync(dir)) {
        return [];
    }

    const itens: ArquivoInbox[] = [];
    for (const origem of readdirSync(dir).sort()) {
        const pastaFonte = join(dir, origem);
        // Os Reels viram notas pelo `brain reels importar`, nunca pendências.
        if (origem === "reels" || origem.startsWith(".") || !statSync(pastaFonte).isDirectory()) {
            continue;
        }
        for (const nome of readdirSync(pastaFonte).sort()) {
            const caminho = join(pastaFonte, nome);
            if (!nome.endsWith(".md") || !statSync(caminho).isFile()) {
                continue;
            }
            if (statSync(caminho).size > TAMANHO_MAXIMO) {
                continue;
            }

            const { fields, body } = parseVaultFrontmatter(readFileSync(caminho, "utf-8"));
            const texto = body.trim().replace(/\s+/g, " ");
            if (texto.length === 0) {
                continue;
            }

            const m = NOME_ARQUIVO_RE.exec(nome);
            const quando = m !== null ? `${m[1]} ${m[2]}:${m[3]}` : null;
            const projeto = typeof fields["projeto"] === "string" ? fields["projeto"].trim() : "";
            const prazo = typeof fields["prazo"] === "string" ? fields["prazo"].trim() : "";

            itens.push({
                origem,
                arquivo: `${origem}/${nome}`,
                texto,
                quando,
                ...(projeto.length > 0 ? { projeto } : {}),
                ...(prazo.length > 0 ? { prazo } : {}),
            });
        }
    }
    return itens;
}
