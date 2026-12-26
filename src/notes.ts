// Criação de notas a partir de conversa — a metade de "escrita" do segundo cérebro.
//
// A metade de consulta (buscar) só tem valor se escrever for barato. Aqui a nota
// nasce de uma frase dita ao Claude Code, sem abrir editor nem pensar em nome de
// arquivo.

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";

import { dataLocal } from "./datas.js";
import { commitVault } from "./vault/git.js";
import { brainHome, isValidSlug, projectDir } from "./vault/paths.js";
import { getProject } from "./vault/projects.js";
import { aplicarRelacao, type Relacao } from "./vault/relacao.js";
import { resolveWriteDir, type VaultConfig } from "./vaults.js";

const MAX_SLUG_LENGTH = 60;

/**
 * Transforma um título em nome de arquivo seguro.
 *
 * A sanitização não é cosmética: o título vem do modelo, e algo como
 * "../../.ssh/authorized_keys" escreveria fora da pasta do vault. Sobrevivem apenas
 * letras sem acento, números e hífens.
 */
export function slugify(title: string): string {
    const slug = title
        .normalize("NFD")                    // separa letra e acento ("ç" → "c" + cedilha)
        .replace(/[\u0300-\u036f]/g, "")     // remove os acentos, agora soltos
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")         // tudo que não é letra/número vira hífen
        .replace(/^-+|-+$/g, "")             // sem hífen sobrando nas pontas
        .slice(0, MAX_SLUG_LENGTH)
        .replace(/-+$/, "");

    return slug.length > 0 ? slug : "nota";
}

/** Escolhe um nome livre, acrescentando sufixo se já existir arquivo com aquele nome. */
function availablePath(dir: string, slug: string): string {
    let candidate = join(dir, `${slug}.md`);
    let counter = 2;

    while (existsSync(candidate)) {
        candidate = join(dir, `${slug}-${counter}.md`);
        counter++;
    }
    return candidate;
}

export type SavedNote = {
    /** Caminho absoluto do arquivo criado. */
    path: string;
    /** Caminho relativo à pasta de escrita — é assim que a nota será citada. */
    label: string;
    /** A nota foi gravada, mas a antiga não pôde ser marcada. */
    aviso?: string | undefined;
};

export type OpcoesNota = {
    /** Nota do mesmo projeto que esta substitui ou atualiza. */
    relacao?: Relacao | undefined;
    /** `AAAA-MM-DD` em que vale repensar a decisão. */
    revisarEm?: string | undefined;
    /** Lição que vale para qualquer projeto. */
    geral?: boolean | undefined;
};

export type SaveNoteError = { error: string };

function isInsideDir(filePath: string, dirPath: string): boolean {
    const rel = relative(resolve(dirPath), resolve(filePath));
    return rel.length > 0 && !rel.startsWith("..") && !rel.includes(`..${sep}`);
}

export function saveNote(
    vault: string,
    config: VaultConfig,
    title: string,
    content: string,
    opcoes: OpcoesNota = {},
): SavedNote | SaveNoteError {
    const { relacao, revisarEm, geral } = opcoes;
    if (revisarEm !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(revisarEm)) {
        return { error: `Data de revisão inválida: "${revisarEm}". Use AAAA-MM-DD.` };
    }

    const writeDir = resolveWriteDir(config);

    if (writeDir === null) {
        return {
            error: `O vault "${vault}" não declara onde criar notas. Acrescente "writeTo" `
                + `à configuração dele em vaults.json, apontando para uma das pastas de "sources" `
                + `— de preferência uma pasta pessoal, não o repositório de um projeto de trabalho.`,
        };
    }

    const filePath = availablePath(writeDir, slugify(title));

    // Cinto e suspensório: mesmo com o slug sanitizado, confirma que o caminho final
    // está de fato dentro da pasta de escrita antes de gravar qualquer coisa.
    if (!isInsideDir(filePath, writeDir)) {
        return { error: "Caminho de destino inválido — a nota ficaria fora da pasta do vault." };
    }

    const today = dataLocal();
    const body = content.trim();

    // Front-matter: metadados que a busca semântica não deduz do texto — data para
    // filtrar por período, status para marcar decisão revista depois.
    const frontmatter = [
        "---",
        `data: ${today}`,
        `projeto: ${vault}`,
        "status: ativo",
        ...(revisarEm !== undefined ? [`revisar_em: ${revisarEm}`] : []),
        ...(geral === true ? ["geral: true"] : []),
        "---",
        "",
    ].join("\n");

    const markdown = `${frontmatter}\n# ${title.trim()}\n\n_Registrado em ${today}._\n\n${body}\n`;

    mkdirSync(writeDir, { recursive: true });
    writeFileSync(filePath, markdown, "utf-8");

    const noVaultCentral = isValidSlug(vault) && getProject(vault) !== null && isInsideDir(filePath, brainHome());

    // Depois de gravar a nova, e antes do commit, para as duas mudanças irem juntas.
    let aviso: string | undefined;
    if (relacao !== undefined) {
        const erro = noVaultCentral
            ? aplicarRelacao(vault, relacao, relative(projectDir(vault), filePath).split(sep).join("/"))
            : "só funciona em projetos do vault central";
        aviso = erro === null ? undefined : `A nota antiga não foi marcada: ${erro}.`;
    }

    if (noVaultCentral) {
        commitVault(`decisao(${vault}): ${title.trim()}`);
    }

    return { path: filePath, label: relative(writeDir, filePath), aviso };
}
