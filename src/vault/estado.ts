import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { withLockSync } from "./lock.js";
import { internalDir, projectDir } from "./paths.js";
import { buildEstadoModelo, type Project } from "./projects.js";

export const ESTADO_MAX_LINHAS = 40;

function countLines(text: string): number {
    if (text.length === 0) {
        return 0;
    }
    return text.replace(/\r?\n$/, "").split(/\r?\n/).length;
}

/** Lê `projetos/<slug>/estado.md`, ou retorna `null` se ainda não existir. */
export function readEstado(slug: string): string | null {
    const filePath = join(projectDir(slug), "estado.md");
    if (!existsSync(filePath)) {
        return null;
    }
    return readFileSync(filePath, "utf-8");
}

/**
 * Grava `projetos/<slug>/estado.md` de forma atômica (tmp + rename).
 * Emite aviso no stderr se ultrapassar `ESTADO_MAX_LINHAS`.
 */
export function writeEstado(slug: string, markdown: string): void {
    const dir = projectDir(slug);
    mkdirSync(dir, { recursive: true });

    const lines = countLines(markdown);
    if (lines > ESTADO_MAX_LINHAS) {
        process.stderr.write(
            `[aviso] estado.md de "${slug}" tem ${lines} linhas (recomendado: até ${ESTADO_MAX_LINHAS}).\n`,
        );
    }

    const targetPath = join(dir, "estado.md");
    const tmpPath = join(
        dir,
        `.estado.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`,
    );

    try {
        writeFileSync(tmpPath, markdown, "utf-8");
        renameSync(tmpPath, targetPath);
    } catch (error) {
        if (existsSync(tmpPath)) {
            try {
                unlinkSync(tmpPath);
            } catch {
                // ignora erro de limpeza
            }
        }
        throw error;
    }
}

/**
 * Carimbo do estado: horário da sessão que gerou o `estado.md` atual de cada projeto,
 * em `.brain/estado-carimbo.json`. Permite à recuperação saber se tem a foto mais nova.
 */
function caminhoCarimbos(): string {
    return join(internalDir(), "estado-carimbo.json");
}

export function lerCarimbos(): Record<string, string> {
    try {
        const dados: unknown = JSON.parse(readFileSync(caminhoCarimbos(), "utf-8"));
        return typeof dados === "object" && dados !== null ? (dados as Record<string, string>) : {};
    } catch {
        return {};
    }
}

function caminhoHashes(): string {
    return join(internalDir(), "estado-hash.json");
}

function hashEstado(slug: string): string {
    return createHash("sha256").update(readEstado(slug) ?? "").digest("hex");
}

function lerHashes(): Record<string, string> {
    try {
        const dados: unknown = JSON.parse(readFileSync(caminhoHashes(), "utf-8"));
        return typeof dados === "object" && dados !== null ? (dados as Record<string, string>) : {};
    } catch {
        return {};
    }
}

function gravarJson(destino: string, dados: Record<string, string>): void {
    const tmp = `${destino}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(dados, null, 2)}\n`, "utf-8");
    renameSync(tmp, destino);
}

/**
 * O estado atual é exatamente o que o sistema gravou por último? Se não for (ou se não há
 * registro), alguém editou à mão, e um job automático não deve reescrever.
 */
export function estadoEhDoSistema(slug: string): boolean {
    return lerHashes()[slug] === hashEstado(slug);
}

/**
 * Carimba o estado que o sistema acabou de gravar e guarda a impressão digital dele. Os dois
 * arquivos são de todos os projetos, e a trava de quem chama é de um só: sem trava própria, dois
 * fins de sessão juntos perdiam registro ou deixavam o JSON quebrado.
 */
export function gravarCarimboEstado(slug: string, quando: Date): void {
    withLockSync("estado-registros", () => {
        gravarJson(caminhoHashes(), { ...lerHashes(), [slug]: hashEstado(slug) });
        gravarJson(caminhoCarimbos(), { ...lerCarimbos(), [slug]: quando.toISOString() });
    });
}

/**
 * Uma sessão recuperada pode reescrever o estado? Sim se ele ainda é o modelo vazio
 * (projeto recém-descoberto) ou se a sessão é mais nova que a que gerou o estado.
 * Sem carimbo e com conteúdo: não — não dá para saber de quando ele é.
 */
export function estadoPodeReceber(project: Project, estadoAtual: string, sessao: Date): boolean {
    if (estadoAtual.trim() === buildEstadoModelo(project.nome).trim() || estadoAtual.trim() === "") {
        return true;
    }
    const carimbo = lerCarimbos()[project.slug];
    return carimbo !== undefined && sessao.getTime() > new Date(carimbo).getTime();
}
