// O Atalho do iPhone pode enviar o mesmo Reel em dias diferentes. O código
// identifica a nota, e o estado local permite repetir só a busca da legenda
// sem precisar marcar ou apagar nada no clone do brain-inbox.

import { execFileSync } from "node:child_process";
import {
    existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { recordHealth } from "../health.js";
import { formatYamlScalar, parseVaultFrontmatter } from "./frontmatter.js";
import { commitVault } from "./git.js";
import { inboxDir } from "./inbox.js";
import { lockDir, withLockSync } from "./lock.js";
import { brainHome, internalDir } from "./paths.js";
import { formatLocalIsoDate, isValidHora, isValidIsoDate } from "./pendencias.js";

type Registro = {
    arquivoOrigem: string;
    nota: string;
    legenda: "ok" | "pendente" | "indisponivel";
    tentativas: number;
    importadoEm: string;
};

type Entrada = {
    arquivoOrigem: string;
    codigo: string;
    url: string;
    recebido: string;
    comentario: string;
};

type Metadados = { autor: string; legenda: string };

const MAX_TENTATIVAS = 5;
const MAX_LEGENDA = 8 * 1024;
// Exige o domínio inteiro, inclusive ao reconhecer um link sem protocolo no texto.
const LINK = /(?:^|(?<=[\s(<"']))(?:https?:\/\/)?(?:www\.)?instagram\.com\/(reels?|p)\/([\w-]+)\/?(?:[?#][^\s<>"')]+)?(?=$|[\s)>"',.!])/i;

function lerEntrada(pasta: string, nome: string): Entrada | null {
    const caminho = join(pasta, nome);
    const info = lstatSync(caminho);
    if (!info.isFile() || info.size > 64 * 1024) {
        throw new Error("esperado um arquivo comum de até 64 KB");
    }
    const { fields, body } = parseVaultFrontmatter(readFileSync(caminho, "utf-8"));
    const link = typeof fields.url === "string" ? LINK.exec(fields.url) : null;
    const encontrado = link ?? LINK.exec(body);
    if (!encontrado) {
        return null;
    }
    const codigo = encontrado[2]!;
    const tipo = encontrado[1]?.toLowerCase() === "p" ? "p" : "reel";
    const data = /^(\d{4}-\d{2}-\d{2})-(\d{2})(\d{2})(?:-.*)?\.md$/.exec(nome);
    const hora = `${data?.[2]}:${data?.[3]}`;
    const recebido = data && isValidIsoDate(data[1]!) && isValidHora(hora)
        ? `${data[1]} ${hora}`
        : `${formatLocalIsoDate(info.mtime)} ${info.mtime.toTimeString().slice(0, 5)}`;
    return {
        arquivoOrigem: `reels/${nome}`,
        codigo,
        url: `https://www.instagram.com/${tipo}/${codigo}/`,
        recebido,
        // Sem frontmatter, o Atalho manda "url: <link>" no corpo: tirado o link, o rótulo
        // "url:" sobraria sozinho e viraria um comentário falso na nota.
        comentario: (link ? body : body.replace(encontrado[0], ""))
            .replace(/^[ \t]*url:[ \t]*$/gim, "")
            .trim(),
    };
}

function texto(valor: unknown): string {
    return typeof valor === "string" ? valor.trim() : "";
}

function buscarLegenda(url: string): Metadados | null {
    try {
        const bin = process.env.BRAIN_YTDLP_BIN?.trim() || "yt-dlp";
        const saida = execFileSync(bin, ["-J", "--skip-download", url], {
            encoding: "utf-8",
            stdio: ["ignore", "pipe", "pipe"],
            timeout: 30_000,
            maxBuffer: 8 * 1024 * 1024,
        });
        const dados = JSON.parse(saida) as Record<string, unknown>;
        const legenda = texto(dados.description) || texto(dados.title);
        const autor = texto(dados.uploader) || texto(dados.channel);
        return legenda ? { legenda, autor } : null;
    } catch {
        // Inclusive sem o binário ou sem rede, ainda vale salvar o link e o comentário.
        return null;
    }
}

// A legenda é texto de terceiros. Escapar também o título evita criar links
// no grafo, imagens, tags e blocos Markdown ao abrir a nota no Obsidian.
function textoLiteral(valor: string): string {
    return valor.replace(/\r\n?/g, "\n")
        .replace(/([\\[\]<>`*_#|~$])/g, "\\$1")
        .replace(/^([ \t]*)([-+=]|\d+[.)])/gm, "$1\\$2");
}

function montarNota(entrada: Entrada, status: Registro["legenda"], dados: Metadados | null): string {
    // Buffer.write corta em bytes sem partir um caractere UTF-8, inclusive emojis.
    const buffer = Buffer.alloc(MAX_LEGENDA);
    const bytes = buffer.write(textoLiteral(dados?.legenda ?? ""));
    const legenda = buffer.toString("utf-8", 0, bytes);
    const titulo = dados
        ? textoLiteral([...dados.legenda.split(/[\r\n]/, 1)[0]!].slice(0, 80).join(""))
        : `Reel ${entrada.codigo}`;
    const autor = (dados?.autor ?? "").replace(/\s+/g, " ").replaceAll("[", "［");
    const comentario = entrada.comentario.replace(/\r\n?/g, "\n").replace(/^/gm, "> ");
    return [
        "---",
        "tipo: reel",
        `url: ${entrada.url}`,
        `autor: ${formatYamlScalar(autor)}`,
        `recebido: ${entrada.recebido}`,
        `legenda: ${status}`,
        "tags: [reel]",
        "---",
        `# ${titulo}`,
        "",
        ...(entrada.comentario ? [comentario, ""] : []),
        "## Legenda",
        "",
        ...(legenda ? [legenda, ""] : []),
        `[Abrir no Instagram](${entrada.url})`,
        "",
    ].join("\n");
}

function gravarAtomico(caminho: string, conteudo: string): void {
    mkdirSync(dirname(caminho), { recursive: true });
    const temporario = `${caminho}.${process.pid}.tmp`;
    try {
        writeFileSync(temporario, conteudo, "utf-8");
        renameSync(temporario, caminho);
    } finally {
        rmSync(temporario, { force: true });
    }
}

function lerEstado(caminho: string): Map<string, Registro> {
    if (!existsSync(caminho)) {
        return new Map();
    }
    // Não zerar um estado corrompido: isso reiniciaria as tentativas e poderia
    // sobrescrever notas. Só aceitamos caminhos gerados para o próprio código.
    const estado = JSON.parse(readFileSync(caminho, "utf-8")) as Record<string, Registro>;
    if (!estado || typeof estado !== "object" || Array.isArray(estado)) {
        throw new Error("Estado inválido em reels.json.");
    }
    for (const [codigo, item] of Object.entries(estado)) {
        if (!item || !/^[\w-]+$/.test(codigo)
            || !/^reels\/\d{4}-\d{2}-\d{2}-[\w-]+\.md$/.test(item.nota)
            || !item.nota.endsWith(`-${codigo}.md`)
            || !["ok", "pendente", "indisponivel"].includes(item.legenda)
            || !Number.isInteger(item.tentativas) || item.tentativas < 1
            || typeof item.arquivoOrigem !== "string" || typeof item.importadoEm !== "string") {
            throw new Error(`Registro inválido em reels.json para ${codigo}.`);
        }
    }
    return new Map(Object.entries(estado));
}

function importarSemTrava(pasta: string): ResultadoImportacao {
    const caminho = join(internalDir(), "reels.json");
    const estado = lerEstado(caminho);
    const avisos: string[] = [];
    const ignorados: string[] = [];
    const entradas = new Map<string, Entrada>();
    for (const nome of readdirSync(pasta).sort()) {
        if (!nome.endsWith(".md")) {
            continue;
        }
        try {
            const entrada = lerEntrada(pasta, nome);
            if (!entrada) {
                // O clone só cresce (ninguém apaga arquivo lá): se isto fosse aviso, um
                // único arquivo sem URL deixaria a Saúde vermelha para sempre.
                ignorados.push(`${nome} sem URL válida do Instagram.`);
                continue;
            }
            const anterior = estado.get(entrada.codigo);
            if (anterior && anterior.legenda !== "pendente") {
                continue;
            }
            // Uma tentativa por execução. Em reenvios, preservar o primeiro comentário.
            if (!entradas.has(entrada.codigo) || entrada.arquivoOrigem === anterior?.arquivoOrigem) {
                entradas.set(entrada.codigo, entrada);
            }
        } catch (erro) {
            avisos.push(`Falha ao ler ${nome}: ${erro}`);
        }
    }

    let novas = 0;
    let atualizadas = 0;
    let adotadas = 0;
    for (const entrada of entradas.values()) {
        const { codigo, recebido } = entrada;
        const anterior = estado.get(codigo);
        const agora = new Date();
        // Nota já existe mas o estado não a conhece (reels.json apagado ou perdido):
        // adota a nota em vez de reescrevê-la, para não apagar anotações manuais.
        const candidata = `reels/${recebido.slice(0, 10)}-${codigo}.md`;
        if (!anterior && existsSync(join(brainHome(), candidata))) {
            const { fields } = parseVaultFrontmatter(readFileSync(join(brainHome(), candidata), "utf-8"));
            const lida = fields["legenda"];
            estado.set(codigo, {
                arquivoOrigem: entrada.arquivoOrigem,
                nota: candidata,
                legenda: lida === "ok" || lida === "indisponivel" ? lida : "pendente",
                tentativas: 1,
                importadoEm: agora.toISOString(),
            });
            adotadas++;
            continue;
        }
        // Um lote com muitas consultas de 30 s pode ultrapassar os 10 min da trava.
        utimesSync(lockDir("reels"), agora, agora);
        const dados = buscarLegenda(entrada.url);
        const tentativas = (anterior?.tentativas ?? 0) + 1;
        const legenda = dados ? "ok" : tentativas >= MAX_TENTATIVAS ? "indisponivel" : "pendente";
        const nota = anterior?.nota ?? candidata;
        if (!dados) {
            avisos.push(`Reel ${codigo} com legenda ${legenda} (tentativa ${tentativas}/${MAX_TENTATIVAS}).`);
        }
        if (anterior?.legenda !== legenda) {
            try {
                gravarAtomico(join(brainHome(), nota), montarNota(entrada, legenda, dados));
            } catch (erro) {
                avisos.push(`Falha ao gravar ${nota}: ${erro}`);
                continue;
            }
            if (anterior) {
                atualizadas++;
            } else {
                novas++;
            }
        }
        estado.set(codigo, {
            arquivoOrigem: anterior?.arquivoOrigem ?? entrada.arquivoOrigem,
            nota, legenda, tentativas,
            importadoEm: anterior?.importadoEm ?? agora.toISOString(),
        });
    }
    if (novas + atualizadas > 0) {
        commitVault(`reels: grava ${novas + atualizadas} nota(s)`);
    }
    if (entradas.size > 0) {
        gravarAtomico(caminho, JSON.stringify(Object.fromEntries(estado), null, 2) + "\n");
    }
    const resumo = `${novas} nova(s), ${atualizadas} atualizada(s), ${adotadas} adotada(s), `
        + `${avisos.length} aviso(s), ${ignorados.length} ignorado(s)`;
    return { resumo, avisos, ignorados };
}

type ResultadoImportacao = { resumo: string; avisos: string[]; ignorados: string[] };

export function importarReels(): ResultadoImportacao {
    return withLockSync("reels", () => {
        const clone = inboxDir();
        const pasta = clone && join(clone, "reels");
        const resultado: ResultadoImportacao = pasta && existsSync(pasta) && lstatSync(pasta).isDirectory()
            ? importarSemTrava(pasta)
            : { resumo: "Sem pasta de Reels configurada.", avisos: [], ignorados: [] };
        const { resumo, avisos, ignorados } = resultado;
        // Ignorados aparecem no detalhe, mas só avisos de verdade deixam a Saúde vermelha.
        recordHealth("reels", avisos.length === 0, [resumo, ...avisos, ...ignorados].join("\n"));
        return resultado;
    });
}
