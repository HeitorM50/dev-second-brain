import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { accessSync, constants as fsConstants, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { recordHealth } from "../health.js";
import { registrarEventoCriado } from "./agenda-concluidas.js";
import { commitVault } from "./git.js";
import { withLockSync } from "./lock.js";
import { lerArquivosInbox } from "./inbox.js";
import { brainHome, internalDir } from "./paths.js";
import {
    PENDENCIAS_LOCK_NAME,
    appendPendenciaToMarkdown,
    categoriaCalada,
    formatDataCompleta,
    formatDataCurta,
    formatLocalIsoDate,
    formatPendenciaLine,
    isValidHora,
    isValidIsoDate,
    parsePendenciasDetalhadas,
    pendenciasPath,
} from "./pendencias.js";
import { listProjects } from "./projects.js";

export {
    appendPendenciaToMarkdown,
    formatDataCompleta,
    formatDataCurta,
    formatLocalIsoDate,
    isValidHora,
    isValidIsoDate,
    pendenciasPath,
};

export type CaixaItem = {
    id: string;
    texto: string;
    quando: string | null;
    /** Só em itens do brain-inbox: a pasta da fonte (ex.: "duet"). */
    origem?: string;
    /** Dicas opcionais que a fonte anotou no frontmatter. */
    projeto?: string;
    prazo?: string;
};

export type CaixaProcessadaEntry = {
    texto: string;
    quando: string | null;
    processadaEm: string;
};

type CaixaStateFile = {
    processadas: Record<string, CaixaProcessadaEntry>;
};

export type AplicarItemInput = {
    id: string;
    projeto: string | null;
    titulo: string;
    data?: string | undefined;
    hora?: string | undefined;
};

export type AplicarResultadoItem = {
    id: string;
    titulo: string;
    secao: string;
    data?: string;
    hora?: string;
    eventId?: string;
    eventoJaExistia?: boolean;
    jaProcessado?: boolean;
    rejeitado?: boolean;
    aviso?: string;
    erroCalendario?: string;
};

export type AplicarResultado = {
    itens: AplicarResultadoItem[];
    avisos: string[];
    erros: string[];
    commitado: boolean;
};

export type PendenciaComData = {
    secao: string;
    titulo: string;
    data: string;
    hora?: string;
};

const ORCA_TIMEOUT_MS = 30_000;

/** Procura um executável pelo nome nas pastas do PATH; devolve o caminho ou `null`. */
function acharNoPath(nome: string, pathVar: string): string | null {
    for (const dir of pathVar.split(delimiter)) {
        if (dir.length === 0) {
            continue;
        }
        const candidato = join(dir, nome);
        try {
            accessSync(candidato, fsConstants.X_OK);
            return candidato;
        } catch {
            // não está nesta pasta (ou não é executável): tenta a próxima
        }
    }
    return null;
}

/**
 * Binário do Orca usado pelo motor. Ordem:
 * 1. `BRAIN_ORCA_BIN` (override explícito, usado nos testes);
 * 2. `ORCA_CLI_COMMAND` (o Orca exporta em algumas sessões);
 * 3. `orca-ide` no PATH: fica em `~/.local/bin` e funciona fora dos terminais do Orca;
 * 4. `orca` no PATH: no Linux, só existe dentro dos terminais do Orca (é um shim), e fora
 *    dele o nome pode ser o leitor de tela do GNOME. Por isso vem depois do `orca-ide`.
 * Se nada for achado, devolve `orca` (o erro ENOENT aparece na seção Saúde).
 */
export function orcaBin(env: NodeJS.ProcessEnv = process.env): string {
    for (const chave of ["BRAIN_ORCA_BIN", "ORCA_CLI_COMMAND"]) {
        const valor = env[chave]?.trim();
        if (valor !== undefined && valor.length > 0) {
            return valor;
        }
    }
    const pathVar = env["PATH"] ?? "";
    return acharNoPath("orca-ide", pathVar) ?? acharNoPath("orca", pathVar) ?? "orca";
}

/** Caminho de `<BRAIN_HOME>/caixa.md`. */
export function caixaPath(): string {
    return join(brainHome(), "caixa.md");
}

/** Caminho de `<BRAIN_HOME>/.brain/caixa.json`. */
export function caixaStatePath(): string {
    return join(internalDir(), "caixa.json");
}

/** Caminho de `<BRAIN_HOME>/.brain/eventos.json`. */
export function eventosStatePath(): string {
    return join(internalDir(), "eventos.json");
}

function writeAtomic(targetPath: string, content: string): void {
    const dir = dirname(targetPath);
    mkdirSync(dir, { recursive: true });

    const tmpPath = join(
        dir,
        `.caixa.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`,
    );

    try {
        writeFileSync(tmpPath, content, "utf-8");
        renameSync(tmpPath, targetPath);
    } catch (error) {
        if (existsSync(tmpPath)) {
            try {
                unlinkSync(tmpPath);
            } catch {
                // ignora falha de limpeza
            }
        }
        throw error;
    }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Hash determinístico de uma linha da caixa baseado no texto normalizado e na data/hora. */
export function computeCaixaId(texto: string, quando: string | null): string {
    const normalizedText = texto.trim().replace(/\s+/g, " ");
    const normalizedQuando = (quando ?? "").trim();
    return createHash("sha256")
        .update(`${normalizedQuando}\n${normalizedText}`, "utf-8")
        .digest("hex")
        .slice(0, 16);
}

const TIMESTAMP_PREFIX_RE = /^(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}:\d{2}))?\s*(?:·|•|\||-)\s*(.+)$/;

/**
 * Analisa as linhas de `caixa.md`.
 * Ignora comentários HTML (inclusive de várias linhas), linhas em branco,
 * títulos markdown (`# ...`) e separadores (`---`).
 * Aceita linhas com ou sem o prefixo `- AAAA-MM-DD HH:MM · `.
 */
export function parseCaixaMarkdown(content: string): CaixaItem[] {
    const items: CaixaItem[] = [];
    const seen = new Set<string>();
    const withoutComments = content.replace(/<!--[\s\S]*?-->/g, "");

    for (const rawLine of withoutComments.split(/\r?\n/)) {
        const trimmed = rawLine.trim();
        if (trimmed.length === 0) {
            continue;
        }
        if (/^#{1,6}\s+/.test(trimmed) || /^[-*_]{3,}$/.test(trimmed)) {
            continue;
        }

        const withoutBullet = trimmed.replace(/^[-*+]\s+/, "").trim();
        if (withoutBullet.length === 0) {
            continue;
        }

        let quando: string | null = null;
        let texto = withoutBullet;

        const match = TIMESTAMP_PREFIX_RE.exec(withoutBullet);
        if (match !== null) {
            const datePart = match[1] ?? "";
            const timePart = match[2];
            const rest = (match[3] ?? "").trim();
            if (isValidIsoDate(datePart) && (timePart === undefined || isValidHora(timePart))) {
                quando = timePart !== undefined ? `${datePart} ${timePart}` : datePart;
                texto = rest;
            }
        }

        const cleanTexto = texto.trim();
        if (cleanTexto.length === 0) {
            continue;
        }

        const id = computeCaixaId(cleanTexto, quando);
        if (seen.has(id)) {
            continue;
        }
        seen.add(id);

        items.push({ id, texto: cleanTexto, quando });
    }

    return items;
}

/** Lê o mapa de linhas já processadas em `.brain/caixa.json`. */
export function readProcessadas(): Record<string, CaixaProcessadaEntry> {
    const file = caixaStatePath();
    if (!existsSync(file)) {
        return {};
    }

    try {
        const parsed = JSON.parse(readFileSync(file, "utf-8")) as unknown;
        if (!isPlainObject(parsed) || !isPlainObject(parsed["processadas"])) {
            return {};
        }

        const out: Record<string, CaixaProcessadaEntry> = {};
        for (const [id, entry] of Object.entries(parsed["processadas"])) {
            if (
                isPlainObject(entry)
                && typeof entry["texto"] === "string"
                && (typeof entry["quando"] === "string" || entry["quando"] === null)
                && typeof entry["processadaEm"] === "string"
            ) {
                out[id] = {
                    texto: entry["texto"],
                    quando: entry["quando"],
                    processadaEm: entry["processadaEm"],
                };
            }
        }
        return out;
    } catch {
        return {};
    }
}

function writeProcessadas(processadas: Record<string, CaixaProcessadaEntry>): void {
    const payload: CaixaStateFile = { processadas };
    writeAtomic(caixaStatePath(), `${JSON.stringify(payload, null, 2)}\n`);
}

/** Lê o mapa `id → eventId` de `.brain/eventos.json`. */
export function readEventos(): Record<string, string> {
    const file = eventosStatePath();
    if (!existsSync(file)) {
        return {};
    }

    try {
        const parsed = JSON.parse(readFileSync(file, "utf-8")) as unknown;
        if (!isPlainObject(parsed)) {
            return {};
        }

        const out: Record<string, string> = {};
        for (const [id, eventId] of Object.entries(parsed)) {
            if (typeof eventId === "string" && eventId.trim().length > 0) {
                out[id] = eventId;
            }
        }
        return out;
    } catch {
        return {};
    }
}

function writeEventos(eventos: Record<string, string>): void {
    writeAtomic(eventosStatePath(), `${JSON.stringify(eventos, null, 2)}\n`);
}

/**
 * Todos os itens da caixa: as linhas de `caixa.md` (Siri, via Dropbox) mais os
 * arquivos do brain-inbox (Duet, via GitHub). O id usa a mesma conta nos dois
 * (texto + quando), então o registro de processados em caixa.json vale para ambos.
 */
export function itensDaCaixa(): CaixaItem[] {
    const file = caixaPath();
    const daCaixa = existsSync(file) ? parseCaixaMarkdown(readFileSync(file, "utf-8")) : [];
    const vistos = new Set(daCaixa.map((item) => item.id));

    const doInbox: CaixaItem[] = [];
    for (const arq of lerArquivosInbox()) {
        const id = computeCaixaId(arq.texto, arq.quando);
        if (vistos.has(id)) {
            continue;
        }
        vistos.add(id);
        doInbox.push({
            id,
            texto: arq.texto,
            quando: arq.quando,
            origem: arq.origem,
            ...(arq.projeto !== undefined ? { projeto: arq.projeto } : {}),
            ...(arq.prazo !== undefined ? { prazo: arq.prazo } : {}),
        });
    }
    return [...daCaixa, ...doInbox];
}

/** Lista itens da caixa (caixa.md + brain-inbox) que ainda não foram processados. */
export function listarPendentes(): CaixaItem[] {
    const processadas = readProcessadas();
    return itensDaCaixa().filter((item) => processadas[item.id] === undefined);
}

/** Devolve `true` se há pelo menos uma linha não processada em `caixa.md`. */
export function temNovidade(): boolean {
    return listarPendentes().length > 0;
}

function extractEventIdFromOrcaResponse(rawStdout: string): string {
    const trimmed = rawStdout.trim();
    if (trimmed.length === 0) {
        throw new Error("Resposta vazia do `orca calendar create`.");
    }

    let parsed: unknown;
    try {
        parsed = JSON.parse(trimmed) as unknown;
    } catch {
        throw new Error(`Resposta JSON inválida do \`orca calendar create\`: ${trimmed.slice(0, 120)}`);
    }

    if (!isPlainObject(parsed)) {
        throw new Error("Resposta inesperada do `orca calendar create`.");
    }

    if (parsed["ok"] === false) {
        const errField = parsed["error"];
        const errMsg =
            typeof errField === "string"
                ? errField
                : isPlainObject(errField) && typeof errField["message"] === "string"
                    ? errField["message"]
                    : "erro retornado pelo Orca";
        throw new Error(errMsg);
    }

    const result = isPlainObject(parsed["result"]) ? parsed["result"] : undefined;
    const eventObj = result !== undefined && isPlainObject(result["event"])
        ? result["event"]
        : isPlainObject(parsed["event"])
            ? parsed["event"]
            : undefined;

    const candidates: unknown[] = [
        eventObj?.["ref"],
        eventObj?.["id"],
        result?.["ref"],
        result?.["eventId"],
        result?.["id"],
        parsed["ref"],
        parsed["eventId"],
        parsed["id"],
    ];

    for (const candidate of candidates) {
        if (typeof candidate === "string" && candidate.trim().length > 0) {
            return candidate.trim();
        }
    }

    throw new Error("Resposta do `orca calendar create` não contém identificador do evento.");
}

/**
 * Procura no Google Calendar (via `orca calendar list --from <data> --to <data> --json`)
 * um evento cujo campo `body` ou `description` contenha `brain:pendencia:<id>`.
 *
 * Limitação conhecida do Orca atual: `orca calendar list --json` retorna apenas campos de
 * resumo (`ref`, `title`, `start`, `end`, `allDay`, `location`, `attendees`, `recurring`,
 * `status`) e omite `description`/`body` (que hoje só vêm em `orca calendar get`). Ainda assim,
 * esta verificação protege contra duplicação assim que o `list` expuser descrição/corpo ou
 * em ambientes/mocks que já incluam esses campos, enquanto `.brain/eventos.json` atua como
 * proteção local imediata.
 */
function findExistingCalendarEvent(id: string, data: string): string | null {
    const marker = `brain:pendencia:${id}`;
    try {
        const stdout = execFileSync(
            orcaBin(),
            ["calendar", "list", "--from", data, "--to", data, "--json"],
            {
                encoding: "utf-8",
                stdio: ["ignore", "pipe", "pipe"],
                timeout: ORCA_TIMEOUT_MS,
            },
        );
        const trimmed = stdout.trim();
        if (trimmed.length === 0) {
            return null;
        }

        const parsed = JSON.parse(trimmed) as unknown;
        let rawList: unknown;
        if (Array.isArray(parsed)) {
            rawList = parsed;
        } else if (isPlainObject(parsed)) {
            if (parsed["ok"] === false) {
                return null;
            }
            const result = isPlainObject(parsed["result"]) ? parsed["result"] : undefined;
            rawList = result?.["events"] ?? parsed["events"];
        }

        if (!Array.isArray(rawList)) {
            return null;
        }

        for (const item of rawList) {
            if (!isPlainObject(item)) {
                continue;
            }
            if (typeof item["status"] === "string" && item["status"].toLowerCase() === "cancelled") {
                continue;
            }
            const body = typeof item["body"] === "string" ? item["body"] : "";
            const description = typeof item["description"] === "string" ? item["description"] : "";
            if (!body.includes(marker) && !description.includes(marker)) {
                continue;
            }

            const eventId = item["ref"] ?? item["eventId"] ?? item["id"];
            if (typeof eventId === "string" && eventId.trim().length > 0) {
                return eventId.trim();
            }
        }
        return null;
    } catch {
        // Se `list` falhar, deixa o fluxo seguir para `create` (que reportará erro se Orca estiver fora).
        return null;
    }
}

function createCalendarEvent(params: {
    id: string;
    titulo: string;
    data: string;
    hora?: string | undefined;
}): string {
    const args = [
        "calendar",
        "create",
        "--title",
        params.titulo,
        "--start",
        params.hora !== undefined ? `${params.data}T${params.hora}` : params.data,
        ...(params.hora !== undefined ? ["--duration", "30m"] : ["--all-day"]),
        "--body",
        `brain:pendencia:${params.id}`,
        "--json",
    ];

    try {
        const stdout = execFileSync(orcaBin(), args, {
            encoding: "utf-8",
            stdio: ["ignore", "pipe", "pipe"],
            timeout: ORCA_TIMEOUT_MS,
        });
        return extractEventIdFromOrcaResponse(stdout);
    } catch (error) {
        const err = error as NodeJS.ErrnoException & { stderr?: string; stdout?: string };
        if (err.code === "ENOENT") {
            throw new Error(`Binário "${orcaBin()}" não encontrado.`);
        }
        const detail = (err.stderr ?? err.stdout ?? err.message ?? String(error)).trim();
        throw new Error(detail.length > 0 ? detail : "falha ao chamar `orca calendar create`");
    }
}

/**
 * Aplica itens classificados em `pendencias.md`, cria eventos no Google Calendar via Orca
 * (sem duplicar, usando `.brain/eventos.json`), marca processados em `.brain/caixa.json`,
 * faz `commitVault` e registra `recordHealth("caixa", ...)`.
 */
export function aplicarClassificacoes(inputs: AplicarItemInput[]): AplicarResultado {
    return withLockSync(PENDENCIAS_LOCK_NAME, () => aplicarClassificacoesSemTrava(inputs));
}

function aplicarClassificacoesSemTrava(inputs: AplicarItemInput[]): AplicarResultado {
    const validSlugs = new Set(listProjects().map((p) => p.slug));
    const processadas = readProcessadas();
    const eventos = readEventos();

    // Índice de itens atuais da caixa para preservar texto/quando originais em caixa.json
    const currentById = new Map<string, CaixaItem>();
    for (const entry of itensDaCaixa()) {
        currentById.set(entry.id, entry);
    }

    const pPath = pendenciasPath();
    const originalPendencias = existsSync(pPath) ? readFileSync(pPath, "utf-8") : "";
    let updatedPendencias = originalPendencias;
    let processadasChanged = false;

    const itensResultado: AplicarResultadoItem[] = [];
    const avisos: string[] = [];
    const erros: string[] = [];

    for (const rawItem of inputs) {
        const id = rawItem.id.trim();
        const titulo = rawItem.titulo.trim().replace(/\s+/g, " ");
        const rawProjeto = rawItem.projeto === null ? null : rawItem.projeto.trim();
        const rawData = rawItem.data?.trim();
        const rawHora = rawItem.hora?.trim();

        const orig = currentById.get(id);
        if (orig === undefined) {
            const aviso = `ID "${id}" não encontrado na caixa; item "${titulo}" ignorado.`;
            avisos.push(aviso);
            itensResultado.push({
                id,
                titulo,
                secao: "Pessoal",
                rejeitado: true,
                aviso,
            });
            continue;
        }

        let secao = "Pessoal";
        let aviso: string | undefined;

        if (rawProjeto !== null && rawProjeto.length > 0) {
            if (validSlugs.has(rawProjeto)) {
                secao = rawProjeto;
            } else {
                secao = "Pessoal";
                aviso = `Projeto "${rawProjeto}" não existe; item "${titulo}" movido para Pessoal.`;
                avisos.push(aviso);
            }
        }

        let dataValida: string | undefined;
        if (rawData !== undefined && rawData.length > 0) {
            if (isValidIsoDate(rawData)) {
                dataValida = rawData;
            } else {
                const msg = `Data inválida "${rawData}" no item "${titulo}"; ignorando data.`;
                avisos.push(msg);
                aviso = aviso !== undefined ? `${aviso} ${msg}` : msg;
            }
        }

        let horaValida: string | undefined;
        if (rawHora !== undefined && rawHora.length > 0 && dataValida !== undefined) {
            if (isValidHora(rawHora)) {
                horaValida = rawHora;
            } else {
                const msg = `Hora inválida "${rawHora}" no item "${titulo}"; criando como dia inteiro.`;
                avisos.push(msg);
                aviso = aviso !== undefined ? `${aviso} ${msg}` : msg;
            }
        }

        const jaProcessado = processadas[id] !== undefined;
        if (!jaProcessado) {
            const line = formatPendenciaLine(titulo, dataValida, horaValida);
            updatedPendencias = appendPendenciaToMarkdown(updatedPendencias, secao, line);

            processadas[id] = {
                texto: orig.texto,
                quando: orig.quando,
                processadaEm: new Date().toISOString(),
            };
            processadasChanged = true;
        }

        const itemRes: AplicarResultadoItem = {
            id,
            titulo,
            secao,
            ...(dataValida !== undefined ? { data: dataValida } : {}),
            ...(horaValida !== undefined ? { hora: horaValida } : {}),
            ...(jaProcessado ? { jaProcessado: true } : {}),
            ...(aviso !== undefined ? { aviso } : {}),
        };

        if (dataValida !== undefined) {
            const existingEventId = eventos[id];
            if (existingEventId !== undefined) {
                itemRes.eventId = existingEventId;
                itemRes.eventoJaExistia = true;
            } else {
                const remoteEventId = findExistingCalendarEvent(id, dataValida);
                if (remoteEventId !== null) {
                    eventos[id] = remoteEventId;
                    writeEventos(eventos);
                    itemRes.eventId = remoteEventId;
                    itemRes.eventoJaExistia = true;
                } else {
                    try {
                        const eventId = createCalendarEvent({
                            id,
                            titulo,
                            data: dataValida,
                            hora: horaValida,
                        });
                        eventos[id] = eventId;
                        writeEventos(eventos);
                        // Para o `brain hoje` tirar da agenda quando a pendência for concluída.
                        registrarEventoCriado({ ref: eventId, titulo, data: dataValida, hora: horaValida });
                        itemRes.eventId = eventId;
                    } catch (error) {
                        const msg = error instanceof Error ? error.message : String(error);
                        itemRes.erroCalendario = msg;
                        erros.push(`Falha ao criar evento para "${titulo}": ${msg}`);
                    }
                }
            }
        }

        itensResultado.push(itemRes);
    }

    const pendenciasChanged = updatedPendencias !== originalPendencias;
    if (pendenciasChanged) {
        writeAtomic(pPath, updatedPendencias);
    }
    if (processadasChanged) {
        writeProcessadas(processadas);
    }

    let commitado = false;
    if (pendenciasChanged) {
        const novos = itensResultado.filter(
            (i) => i.jaProcessado !== true && i.rejeitado !== true,
        ).length;
        commitado = commitVault(`caixa: aplica ${novos} ${novos === 1 ? "pendência" : "pendências"}`);
    }

    const ok = erros.length === 0;
    const detail = ok
        ? `${itensResultado.length} ${itensResultado.length === 1 ? "item processado" : "itens processados"}`
        : erros.join("; ");
    recordHealth("caixa", ok, detail);

    return {
        itens: itensResultado,
        avisos,
        erros,
        commitado,
    };
}

/**
 * Lê `pendencias.md` e devolve pendências em aberto (`- [ ]`) com data `<= dataLimiteIso` (`AAAA-MM-DD`).
 * Reaproveita o parser de `pendencias.ts`, garantindo que marcadores `➕`/`✅` nunca vazem
 * para o título mostrado na seção Hoje.
 */
export function listarPendenciasAte(
    dataLimiteIso: string,
    referencia: Date = new Date(),
): PendenciaComData[] {
    const file = pendenciasPath();
    if (!existsSync(file)) {
        return [];
    }

    const content = readFileSync(file, "utf-8");
    const { itens } = parsePendenciasDetalhadas(content, referencia);
    const result: PendenciaComData[] = [];
    const calada = categoriaCalada();

    for (const item of itens) {
        if (item.feito || item.prazo === null || item.prazo > dataLimiteIso || calada(item.categoria)) {
            continue;
        }
        result.push({
            secao: item.categoria,
            titulo: item.texto,
            data: item.prazo,
            ...(item.hora !== null ? { hora: item.hora } : {}),
        });
    }

    return result.sort((a, b) => {
        if (a.data !== b.data) {
            return a.data.localeCompare(b.data);
        }
        return (a.hora ?? "99:99").localeCompare(b.hora ?? "99:99");
    });
}
