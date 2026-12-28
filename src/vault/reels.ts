// O Atalho do iPhone pode enviar o mesmo Reel em dias diferentes. O código
// identifica a nota, e o estado local permite repetir a busca da legenda e a análise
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

type Tentativas = {
    tentativas: number;
    proximaTentativa?: string;
};

type Etapa = Tentativas & { status: "ok" | "pendente" | "falhou" };
type Analise = Etapa & {
    /** Ausente quando foi o Gemini; "claude" quando a análise saiu dos frames e do Whisper. */
    via?: "claude";
    /** Uma por rodada com problema, da mais antiga para a mais nova. */
    falhas?: { em: string; motivo: string }[];
};
type Avaliacao = Etapa & {
    veredito?: "aplicar" | "guardar" | "descartar";
    destino?: "front-supremo" | "setup" | "projeto" | "nenhum";
    /** Slug do projeto, só com destino "projeto". */
    projeto?: string;
    arquivoProposta?: string;
};

/** O que a lateral mostra de um Reel avaliado (texto puro, sem escape de Markdown). */
export type CardReel = {
    titulo: string;
    oQueDiz: string;
    motivo: string;
    oQueMudar: string;
    onde: string;
    arquivos: { caminho: string; o_que_muda: string }[];
    passos: string[];
    risco: string;
    /** Do que o vídeo trata, em português: a legenda costuma começar por "Comment HERO". */
    assunto?: string;
    /** Só em guardar e descartar. */
    porQueNao?: PorQueNao;
    mudariaSe?: string;
};

export const POR_QUE_NAO = ["ja_coberto", "sem_projeto", "falta_detalhe", "arriscado"] as const;
export type PorQueNao = typeof POR_QUE_NAO[number];

/** O Heitor discordou da avaliação e o avaliador respondeu. */
export type Troca = { em: string; argumento: string; resposta: string };

type Registro = Tentativas & {
    arquivoOrigem: string;
    nota: string;
    legenda: "ok" | "pendente" | "indisponivel";
    analise?: Analise;
    avaliacao?: Avaliacao;
    card?: CardReel;
    conversa?: Troca[];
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

const INTERVALOS_HORAS = [1, 6, 24, 72];
export const MAX_TENTATIVAS = INTERVALOS_HORAS.length;
const MAX_LEGENDA = 8 * 1024;

export function agora(): Date {
    return process.env.BRAIN_AGORA ? new Date(process.env.BRAIN_AGORA) : new Date();
}

export function chegouAHora(item: Tentativas): boolean {
    return !item.proximaTentativa || Date.parse(item.proximaTentativa) <= agora().getTime();
}

export function registrarTentativa(tentativas: number, sucesso: boolean): Tentativas {
    if (sucesso) return { tentativas };
    // O estado terminal impede outra chamada mesmo depois do último intervalo.
    const horas = INTERVALOS_HORAS[tentativas - 1]!;
    return { tentativas, proximaTentativa: new Date(agora().getTime() + horas * 3_600_000).toISOString() };
}

export function renovarTrava(): void {
    // A validade da trava usa o relógio real, mesmo nos testes com BRAIN_AGORA.
    const instante = new Date();
    utimesSync(lockDir("reels"), instante, instante);
}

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
            env: { ...process.env, GEMINI_API_KEY: undefined },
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
export function textoLiteral(valor: string): string {
    return valor.replace(/\r\n?/g, "\n")
        .replace(/([\\[\]<>`*_#|~$])/g, "\\$1")
        .replace(/^([ \t]*)([-+=])/gm, "$1\\$2")
        // Em "1)" a barra vai antes da pontuação: "\1)" mostraria a barra no Obsidian,
        // porque Markdown só escapa pontuação, não dígitos.
        .replace(/^([ \t]*)(\d+)([.)])/gm, "$1$2\\$3");
}

export function limitarBytes(texto: string, limite: number): string {
    // Buffer.write corta em bytes sem partir um caractere UTF-8, inclusive emojis.
    const buffer = Buffer.alloc(limite);
    const bytes = buffer.write(texto);
    return buffer.toString("utf-8", 0, bytes);
}

function montarNota(entrada: Entrada, status: Registro["legenda"], dados: Metadados | null, anterior?: string): string {
    const legenda = limitarBytes(textoLiteral(dados?.legenda ?? ""), MAX_LEGENDA);
    const titulo = dados
        ? textoLiteral([...dados.legenda.split(/[\r\n]/, 1)[0]!].slice(0, 80).join(""))
        : `Reel ${entrada.codigo}`;
    const autor = (dados?.autor ?? "").replace(/\s+/g, " ").replaceAll("[", "［");
    if (anterior !== undefined) {
        // Enquanto a legenda estava pendente, a nota pode ter ganhado uma
        // análise e anotações manuais. Só preencher os campos gerados vazios.
        let nota = anterior.replace(/^legenda: pendente$/m, `legenda: ${status}`);
        if (dados) {
            nota = nota.replace(/^autor: ""$/m, () => `autor: ${formatYamlScalar(autor)}`)
                .replace(new RegExp(`^# Reel ${entrada.codigo}$`, "m"), () => `# ${titulo}`)
                .replace(/^## Legenda$/m, () => `## Legenda\n\n${legenda}`);
        }
        return nota;
    }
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

export function gravarAtomico(caminho: string, conteudo: string): void {
    mkdirSync(dirname(caminho), { recursive: true });
    const temporario = `${caminho}.${process.pid}.tmp`;
    try {
        writeFileSync(temporario, conteudo, "utf-8");
        renameSync(temporario, caminho);
    } finally {
        rmSync(temporario, { force: true });
    }
}

function tentativasValidas(item: Tentativas): boolean {
    return Number.isInteger(item.tentativas) && item.tentativas >= 1
        && (item.proximaTentativa === undefined || (typeof item.proximaTentativa === "string"
            && Number.isFinite(Date.parse(item.proximaTentativa))));
}

function etapaValida(item: Etapa): boolean {
    return !!item && ["ok", "pendente", "falhou"].includes(item.status)
        && (item.status !== "pendente" || item.tentativas < MAX_TENTATIVAS)
        && tentativasValidas(item);
}

function avaliacaoValida(item: Avaliacao): boolean {
    if (!etapaValida(item)) return false;
    const { veredito, destino, projeto, arquivoProposta } = item;
    if ((destino === "projeto") !== (typeof projeto === "string" && projeto.length > 0)) return false;
    if (item.status !== "ok") {
        return veredito === undefined && destino === undefined && arquivoProposta === undefined;
    }
    if (veredito === "aplicar") {
        return (destino === "front-supremo" || destino === "setup" || destino === "projeto")
            && typeof arquivoProposta === "string" && arquivoProposta.length > 0;
    }
    return (veredito === "guardar" || veredito === "descartar")
        && destino === "nenhum" && arquivoProposta === undefined;
}

function arquivoEstado(): string {
    return join(internalDir(), "reels.json");
}

export function gravarEstado(estado: Map<string, Registro>): void {
    gravarAtomico(arquivoEstado(), JSON.stringify(Object.fromEntries(estado), null, 2) + "\n");
}

export function lerEstado(): Map<string, Registro> {
    const caminho = arquivoEstado();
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
            || !tentativasValidas(item)
            || (item.analise !== undefined && !etapaValida(item.analise))
            || (item.avaliacao !== undefined && !avaliacaoValida(item.avaliacao))
            || typeof item.arquivoOrigem !== "string" || typeof item.importadoEm !== "string") {
            throw new Error(`Registro inválido em reels.json para ${codigo}.`);
        }
    }
    return new Map(Object.entries(estado));
}

function importarSemTrava(pasta: string): ResultadoImportacao {
    const estado = lerEstado();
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
            if (anterior && (anterior.legenda !== "pendente" || !chegouAHora(anterior))) {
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
        const instante = agora();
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
                importadoEm: instante.toISOString(),
            });
            adotadas++;
            continue;
        }
        // Um lote com muitas consultas de 30 s pode ultrapassar os 10 min da trava.
        renovarTrava();
        // O importador antigo deixava a quarta falha pendente para uma quinta consulta.
        const esgotado = (anterior?.tentativas ?? 0) >= MAX_TENTATIVAS;
        const dados = esgotado ? null : buscarLegenda(entrada.url);
        const tentativas = esgotado ? MAX_TENTATIVAS : (anterior?.tentativas ?? 0) + 1;
        const legenda = dados ? "ok" : tentativas >= MAX_TENTATIVAS ? "indisponivel" : "pendente";
        const nota = anterior?.nota ?? candidata;
        if (!dados) {
            avisos.push(`Reel ${codigo} com legenda ${legenda} (tentativa ${tentativas}/${MAX_TENTATIVAS}).`);
        }
        if (anterior?.legenda !== legenda) {
            try {
                const destino = join(brainHome(), nota);
                const existente = anterior && existsSync(destino) ? readFileSync(destino, "utf-8") : undefined;
                gravarAtomico(destino, montarNota(entrada, legenda, dados, existente));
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
            nota, legenda, ...registrarTentativa(tentativas, !!dados),
            importadoEm: anterior?.importadoEm ?? instante.toISOString(),
            ...(anterior?.analise && { analise: anterior.analise }),
            ...(anterior?.avaliacao && { avaliacao: anterior.avaliacao }),
            ...(anterior?.card && { card: anterior.card }),
            ...(anterior?.conversa && { conversa: anterior.conversa }),
        });
    }
    if (novas + atualizadas > 0) {
        commitVault(`reels: grava ${novas + atualizadas} nota(s)`);
    }
    if (entradas.size > 0) {
        gravarEstado(estado);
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
