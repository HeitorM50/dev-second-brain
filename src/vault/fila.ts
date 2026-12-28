import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
    existsSync,
    mkdirSync,
    readdirSync,
    readFileSync,
    renameSync,
    unlinkSync,
    writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { recordHealth } from "../health.js";
import { conferirInterno, exigirInternoValido, gravarInterno } from "./estado-interno.js";
import { lerJson } from "./json-interno.js";
import { withLockSync } from "./lock.js";
import { brainHome, internalDir, isValidSlug } from "./paths.js";
import { getProject } from "./projects.js";

export const MAX_ENVIOS_POR_DIA = 2;

export type FilaItem = {
    id: string;
    assunto: string;
    corpo: string;
    projeto?: string;
    criadoEm: string;
};

export type EmailConfig = {
    email: string;
};

export type ResumoMontado = {
    assunto: string;
    corpo: string;
    itens: FilaItem[];
};

export type ResultadoEnvioResumo = {
    enviado: boolean;
    motivo: "enviado" | "fila-vazia" | "dry-run" | "preview" | "limite-diario";
    assunto?: string;
    corpo?: string;
    destinatario?: string;
    draftId?: string;
    itensCount: number;
    enviosHoje: number;
};

type EnviosStore = {
    dias: Record<string, string[]>;
};

function pad2(n: number): string {
    return String(n).padStart(2, "0");
}

export function formatLocalYmd(date: Date): string {
    const year = String(date.getFullYear()).padStart(4, "0");
    const month = pad2(date.getMonth() + 1);
    const day = pad2(date.getDate());
    return `${year}-${month}-${day}`;
}

/** Diretório da fila de e-mails (`<BRAIN_HOME>/.brain/fila-email`). */
export function filaDir(): string {
    return join(internalDir(), "fila-email");
}

/** Caminho da configuração do motor (`<BRAIN_HOME>/.brain/config.json`). */
export function configPath(): string {
    return join(internalDir(), "config.json");
}

/** Caminho do registro de envios diários (`<BRAIN_HOME>/.brain/envios.json`). */
export function enviosPath(): string {
    return join(internalDir(), "envios.json");
}

// Fonte única da escolha do binário do Orca: ver `orcaBin` em caixa.ts.
export { orcaBin } from "./caixa.js";
import { orcaBin } from "./caixa.js";

/** Monta um link `obsidian://open` para um arquivo relativo à raiz do vault. */
export function obsidianLink(relativePath: string): string {
    const vaultName = basename(brainHome());
    const cleanRel = relativePath.replace(/^\/+/, "");
    return `obsidian://open?vault=${encodeURIComponent(vaultName)}&file=${encodeURIComponent(cleanRel)}`;
}

function writeAtomic(targetPath: string, content: string): void {
    const dir = dirname(targetPath);
    mkdirSync(dir, { recursive: true });
    const tmpPath = join(
        dir,
        `.${basename(targetPath)}.${process.pid}.${Date.now()}.${randomBytes(4).toString("hex")}.tmp`,
    );
    try {
        writeFileSync(tmpPath, content, "utf-8");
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

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Lê `<BRAIN_HOME>/.brain/config.json` e retorna o e-mail destinatário. */
export function readEmailConfig(): EmailConfig {
    const file = configPath();
    if (!existsSync(file)) {
        throw new Error(
            `Configuração de e-mail não encontrada em ${file}. Crie o arquivo com { "email": "seu-endereco@exemplo.com" }.`,
        );
    }

    let parsed: unknown;
    try {
        parsed = JSON.parse(readFileSync(file, "utf-8")) as unknown;
    } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        throw new Error(`Arquivo ${file} inválido (JSON malformado): ${msg}`);
    }

    if (!isPlainObject(parsed) || typeof parsed["email"] !== "string" || parsed["email"].trim().length === 0) {
        throw new Error(
            `Campo "email" ausente ou vazio em ${file}. Configure { "email": "seu-endereco@exemplo.com" }.`,
        );
    }

    return { email: parsed["email"].trim() };
}

/** Adiciona uma mensagem à fila `.brain/fila-email/<timestamp>-<rand>.json`. */
export function enfileirarEmail(input: {
    assunto: string;
    corpo: string;
    projeto?: string | undefined;
    agora?: Date | undefined;
}): FilaItem {
    const assunto = input.assunto.trim();
    if (assunto.length === 0) {
        throw new Error("Assunto do e-mail na fila não pode ser vazio.");
    }

    let projeto: string | undefined;
    if (input.projeto !== undefined) {
        const trimmed = input.projeto.trim();
        if (trimmed.length > 0) {
            if (!isValidSlug(trimmed)) {
                throw new Error(
                    `Slug de projeto inválido "${trimmed}": use apenas letras minúsculas, dígitos e hífen ([a-z0-9-]+).`,
                );
            }
            projeto = trimmed;
        }
    }

    const agora = input.agora ?? new Date();
    const ts = String(agora.getTime()).padStart(14, "0");
    const rand = randomBytes(4).toString("hex");
    const id = `${ts}-${rand}`;

    const item: FilaItem = {
        id,
        assunto,
        corpo: input.corpo.replace(/\r\n/g, "\n").trim(),
        criadoEm: agora.toISOString(),
    };
    if (projeto !== undefined) {
        item.projeto = projeto;
    }

    const dir = filaDir();
    mkdirSync(dir, { recursive: true });
    writeAtomic(join(dir, `${id}.json`), `${JSON.stringify(item, null, 2)}\n`);
    return item;
}

/** Lista todos os itens pendentes na fila, em ordem cronológica. */
export function listarFila(): FilaItem[] {
    const dir = filaDir();
    if (!existsSync(dir)) {
        return [];
    }

    const items: FilaItem[] = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isFile() || entry.name.startsWith(".") || !entry.name.endsWith(".json")) {
            continue;
        }
        const filePath = join(dir, entry.name);
        try {
            const parsed = JSON.parse(readFileSync(filePath, "utf-8")) as unknown;
            if (
                !isPlainObject(parsed)
                || typeof parsed["assunto"] !== "string"
                || typeof parsed["corpo"] !== "string"
            ) {
                continue;
            }
            const id = typeof parsed["id"] === "string" && parsed["id"].length > 0
                ? parsed["id"]
                : entry.name.slice(0, -5);
            const criadoEm = typeof parsed["criadoEm"] === "string"
                ? parsed["criadoEm"]
                : "";
            const item: FilaItem = {
                id,
                assunto: parsed["assunto"],
                corpo: parsed["corpo"],
                criadoEm,
            };
            if (typeof parsed["projeto"] === "string" && parsed["projeto"].trim().length > 0) {
                item.projeto = parsed["projeto"].trim();
            }
            items.push(item);
        } catch {
            conferirInterno(); // fica fora do resumo, mas aparece na Saúde
        }
    }

    return items.sort((a, b) => {
        if (a.criadoEm !== b.criadoEm) {
            return a.criadoEm.localeCompare(b.criadoEm);
        }
        return a.id.localeCompare(b.id);
    });
}

function removerItensDaFila(ids: string[]): void {
    const dir = filaDir();
    for (const id of ids) {
        const filePath = join(dir, `${id}.json`);
        if (existsSync(filePath)) {
            unlinkSync(filePath);
        }
    }
}

function readEnviosStore(): EnviosStore {
    // Não usa `lerInterno`, que lançaria: o preview do resumo não depende deste arquivo.
    const lido = lerJson(enviosPath(), "objeto");
    if (lido.tipo === "invalido") {
        conferirInterno();
    }
    try {
        const parsed = lido.tipo === "valido" ? lido.dados : null;
        if (!isPlainObject(parsed)) {
            return { dias: {} };
        }
        const rawDias = isPlainObject(parsed["dias"]) ? parsed["dias"] : parsed;
        const dias: Record<string, string[]> = {};
        for (const [key, value] of Object.entries(rawDias)) {
            if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) {
                continue;
            }
            if (Array.isArray(value)) {
                dias[key] = value.filter((v): v is string => typeof v === "string");
            } else if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
                dias[key] = Array.from({ length: Math.floor(value) }, () => `${key}T00:00:00.000Z`);
            }
        }
        return { dias };
    } catch {
        return { dias: {} };
    }
}

function writeEnviosStore(store: EnviosStore): void {
    gravarInterno("envios.json", store);
}

/** Quantos e-mails de resumo já foram enviados no dia local de `agora`. */
export function enviosNoDia(agora = new Date()): number {
    const store = readEnviosStore();
    const ymd = formatLocalYmd(agora);
    return store.dias[ymd]?.length ?? 0;
}

function registrarEnvio(agora: Date): number {
    const store = readEnviosStore();
    const ymd = formatLocalYmd(agora);
    const list = store.dias[ymd] ?? [];
    list.push(agora.toISOString());
    store.dias[ymd] = list;
    writeEnviosStore(store);
    return list.length;
}

/**
 * Monta assunto e corpo em texto simples do e-mail de resumo a partir dos itens da fila.
 * Período: `manhã` até 14:59 (cobre o envio das 12h), `tarde` a partir de 15:00 (cobre o das 19h).
 */
export function montarResumo(itens: FilaItem[], agora = new Date()): ResumoMontado {
    const dd = pad2(agora.getDate());
    const mm = pad2(agora.getMonth() + 1);
    const periodo = agora.getHours() < 15 ? "manhã" : "tarde";
    const assunto = `Segundo cérebro · ${dd}/${mm} ${periodo}`;

    const porProjeto = new Map<string, FilaItem[]>();
    const gerais: FilaItem[] = [];

    for (const item of itens) {
        if (item.projeto !== undefined && item.projeto.length > 0) {
            const bucket = porProjeto.get(item.projeto) ?? [];
            bucket.push(item);
            porProjeto.set(item.projeto, bucket);
        } else {
            gerais.push(item);
        }
    }

    const blocos: string[] = [];
    const slugsOrdenados = [...porProjeto.keys()].sort((a, b) => a.localeCompare(b));

    for (const slug of slugsOrdenados) {
        const groupItems = porProjeto.get(slug) ?? [];
        let tituloGrupo = slug;
        try {
            const proj = getProject(slug);
            if (proj !== null && proj.nome !== slug) {
                tituloGrupo = `${proj.nome} (${slug})`;
            }
        } catch {
            // slug pode não estar registrado; mantém o slug
        }

        const linhas: string[] = [`[${tituloGrupo}]`];
        for (const item of groupItems) {
            linhas.push(`- ${item.assunto}`);
            if (item.corpo.length > 0) {
                for (const bodyLine of item.corpo.split("\n")) {
                    linhas.push(`  ${bodyLine}`);
                }
            }
        }
        blocos.push(linhas.join("\n"));
    }

    if (gerais.length > 0) {
        const linhas: string[] = ["[Geral]"];
        for (const item of gerais) {
            linhas.push(`- ${item.assunto}`);
            if (item.corpo.length > 0) {
                for (const bodyLine of item.corpo.split("\n")) {
                    linhas.push(`  ${bodyLine}`);
                }
            }
        }
        blocos.push(linhas.join("\n"));
    }

    const linkInicio = obsidianLink("Início.md");
    blocos.push(`---\nPainel (Início.md): ${linkInicio}`);

    return {
        assunto,
        corpo: `${blocos.join("\n\n")}\n`,
        itens,
    };
}

function findDraftIdInValue(value: unknown): string | null {
    if (typeof value === "string") {
        const trimmed = value.trim();
        return trimmed.length > 0 ? trimmed : null;
    }
    if (!isPlainObject(value)) {
        return null;
    }

    const preferredKeys = ["draft", "draftId", "draft_id", "id"] as const;
    // Primeiro prioriza um valor que comece com "gmail:draft:"
    for (const key of preferredKeys) {
        const v = value[key];
        if (typeof v === "string" && v.trim().startsWith("gmail:draft:")) {
            return v.trim();
        }
        if (isPlainObject(v)) {
            const nested = findDraftIdInValue(v);
            if (nested !== null && nested.startsWith("gmail:draft:")) {
                return nested;
            }
        }
    }

    // Depois aceita qualquer string não vazia nas chaves conhecidas
    for (const key of preferredKeys) {
        const v = value[key];
        if (typeof v === "string" && v.trim().length > 0) {
            return v.trim();
        }
        if (isPlainObject(v)) {
            const nested = findDraftIdInValue(v);
            if (nested !== null) {
                return nested;
            }
        }
    }

    // Fallback: procura padrão gmail:draft:... em qualquer campo
    for (const v of Object.values(value)) {
        if (typeof v === "string") {
            const m = /gmail:draft:\S+/.exec(v);
            if (m !== null) {
                return m[0];
            }
        }
    }

    return null;
}

/** Extrai o identificador de rascunho da saída JSON de `orca gmail draft --json`. */
export function extrairDraftId(stdout: string): string {
    const trimmed = stdout.trim();
    if (trimmed.length === 0) {
        throw new Error("Saída vazia de `orca gmail draft --json`.");
    }

    let parsed: unknown;
    try {
        parsed = JSON.parse(trimmed) as unknown;
    } catch {
        const match = /gmail:draft:\S+/.exec(trimmed);
        if (match !== null) {
            return match[0];
        }
        throw new Error(`Resposta inesperada de \`orca gmail draft\`: ${trimmed}`);
    }

    if (isPlainObject(parsed)) {
        if (parsed["ok"] === false) {
            const errMsg =
                typeof parsed["error"] === "string"
                    ? parsed["error"]
                    : isPlainObject(parsed["error"]) && typeof parsed["error"]["message"] === "string"
                        ? parsed["error"]["message"]
                        : typeof parsed["message"] === "string"
                            ? parsed["message"]
                            : "erro desconhecido";
            throw new Error(`\`orca gmail draft\` retornou falha: ${errMsg}`);
        }

        // No envelope padrão do Orca (`{ id, ok, result }`), `id` no topo é o ID da requisição RPC.
        if ("result" in parsed && parsed["result"] !== undefined) {
            const fromResult = findDraftIdInValue(parsed["result"]);
            if (fromResult !== null) {
                return fromResult;
            }
        }

        const fromTop = findDraftIdInValue(parsed);
        if (fromTop !== null) {
            return fromTop;
        }
    } else if (typeof parsed === "string" && parsed.trim().length > 0) {
        return parsed.trim();
    }

    throw new Error(`Não foi possível obter o ID do rascunho em \`orca gmail draft\`: ${trimmed}`);
}

function formatExecError(error: unknown): string {
    const err = error as { stderr?: string; stdout?: string; message?: string };
    const stderr = (err.stderr ?? "").trim();
    if (stderr.length > 0) {
        return stderr;
    }
    const stdout = (err.stdout ?? "").trim();
    if (stdout.length > 0) {
        return stdout;
    }
    return err.message ?? String(error);
}

/**
 * Processa a fila de e-mails para gerar e (opcionalmente) enviar o resumo consolidado.
 * - Fila vazia: nunca envia nada.
 * - Teto: máximo de `MAX_ENVIOS_POR_DIA` (2) envios por dia local.
 * - Os itens só são removidos da fila após `orca gmail send` concluir sem erro.
 */
export function processarResumo(opts: {
    enviar?: boolean | undefined;
    dryRun?: boolean | undefined;
    agora?: Date | undefined;
} = {}): ResultadoEnvioResumo {
    const agora = opts.agora ?? new Date();
    const dryRun = opts.dryRun === true;
    const enviar = opts.enviar === true && !dryRun;

    return withLockSync("fila-email", () => {
        const itens = listarFila();
        const enviosHoje = enviosNoDia(agora);

        if (itens.length === 0) {
            if (enviar) {
                recordHealth("email", true, "fila vazia");
            }
            return {
                enviado: false,
                motivo: "fila-vazia",
                itensCount: 0,
                enviosHoje,
            };
        }

        const resumo = montarResumo(itens, agora);

        if (!enviar) {
            let destinatario: string | undefined;
            try {
                destinatario = readEmailConfig().email;
            } catch {
                // em preview/dry-run sem config, ainda permite visualizar o resumo
            }
            const res: ResultadoEnvioResumo = {
                enviado: false,
                motivo: dryRun ? "dry-run" : "preview",
                assunto: resumo.assunto,
                corpo: resumo.corpo,
                itensCount: itens.length,
                enviosHoje,
            };
            if (destinatario !== undefined) {
                res.destinatario = destinatario;
            }
            return res;
        }

        // Sem o registro de envios não há teto diário. O preview acima segue funcionando.
        try {
            exigirInternoValido("envios.json");
        } catch (error) {
            recordHealth("email", false, error instanceof Error ? error.message : String(error));
            throw error;
        }

        if (enviosHoje >= MAX_ENVIOS_POR_DIA) {
            recordHealth("email", true, `teto diário atingido (${enviosHoje}/${MAX_ENVIOS_POR_DIA})`);
            return {
                enviado: false,
                motivo: "limite-diario",
                assunto: resumo.assunto,
                corpo: resumo.corpo,
                itensCount: itens.length,
                enviosHoje,
            };
        }

        let config: EmailConfig;
        try {
            config = readEmailConfig();
        } catch (error) {
            const msg = error instanceof Error ? error.message : String(error);
            recordHealth("email", false, msg);
            throw error;
        }

        const dir = internalDir();
        mkdirSync(dir, { recursive: true });
        const bodyFile = join(
            dir,
            `.resumo-body-${process.pid}-${Date.now()}-${randomBytes(4).toString("hex")}.txt`,
        );

        const bin = orcaBin();
        let draftId: string;
        try {
            writeFileSync(bodyFile, resumo.corpo, "utf-8");

            let draftStdout: string;
            try {
                draftStdout = execFileSync(
                    bin,
                    [
                        "gmail",
                        "draft",
                        "--to",
                        config.email,
                        "--subject",
                        resumo.assunto,
                        "--body-file",
                        bodyFile,
                        "--json",
                    ],
                    {
                        encoding: "utf-8",
                        stdio: ["ignore", "pipe", "pipe"],
                    },
                );
            } catch (error) {
                throw new Error(`Falha ao criar rascunho via ${bin}: ${formatExecError(error)}`);
            }

            draftId = extrairDraftId(draftStdout);

            try {
                execFileSync(bin, ["gmail", "send", draftId], {
                    encoding: "utf-8",
                    stdio: ["ignore", "pipe", "pipe"],
                });
            } catch (error) {
                throw new Error(`Falha ao enviar rascunho ${draftId} via ${bin}: ${formatExecError(error)}`);
            }
        } catch (error) {
            const msg = error instanceof Error ? error.message : String(error);
            recordHealth("email", false, msg);
            throw error;
        } finally {
            if (existsSync(bodyFile)) {
                try {
                    unlinkSync(bodyFile);
                } catch {
                    // ignora erro de limpeza
                }
            }
        }

        const totalHoje = registrarEnvio(agora);
        removerItensDaFila(itens.map((item) => item.id));
        const sufixoItem = itens.length === 1 ? "1 item" : `${itens.length} itens`;
        recordHealth("email", true, `enviado (${sufixoItem}; ${totalHoje}/${MAX_ENVIOS_POR_DIA} hoje)`);

        return {
            enviado: true,
            motivo: "enviado",
            assunto: resumo.assunto,
            corpo: resumo.corpo,
            destinatario: config.email,
            draftId,
            itensCount: itens.length,
            enviosHoje: totalHoje,
        };
    });
}
