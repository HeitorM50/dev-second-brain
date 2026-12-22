import { spawn, spawnSync } from "node:child_process";
import {
    existsSync,
    mkdirSync,
    readdirSync,
    readFileSync,
    renameSync,
    statSync,
    unlinkSync,
    utimesSync,
    writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { recordHealth } from "../../health.js";
import { readEstado, writeEstado } from "../../vault/estado.js";
import { commitVault } from "../../vault/git.js";
import { appendLog } from "../../vault/log.js";
import { brainHome, internalDir } from "../../vault/paths.js";
import { podeSerProjeto, projetoDaSessao } from "../../vault/descoberta.js";
import { buildEstadoModelo, type Project, projectForPath } from "../../vault/projects.js";
import { withLock } from "../../vault/lock.js";
import { lerTranscript, type TranscriptResumo } from "../../vault/transcript.js";

export const description =
    "Hooks do Claude Code: session-start injeta o estado do projeto; session-end atualiza log e estado.";

const COMPONENTE_SAUDE = "hook-session-end";
const MIN_MENSAGENS_USUARIO = 3;
const CLAUDE_TIMEOUT_MS = 180_000;
// Maior que o timeout do modelo: uma sessão espera a anterior terminar, não desiste antes dela.
const LOCK_TIMEOUT_MS = 5 * 60_000;
const STDIN_TIMEOUT_MS = 2_000;
const BIN_BRAIN = resolve(import.meta.dirname, "..", "..", "..", "bin", "brain");

function printUsage(stream: NodeJS.WriteStream): void {
    stream.write(
        [
            "Uso:",
            "  brain hook session-start   (lê o JSON do hook no stdin)",
            "  brain hook session-end     (lê o JSON do hook no stdin; trabalho pesado vai para um filho destacado)",
            "",
        ].join("\n"),
    );
}

function hooksDesligados(): boolean {
    const valor = process.env["BRAIN_HOOKS_DISABLED"];
    return valor !== undefined && valor.length > 0;
}

/** Lê o stdin inteiro, mas desiste depois de `STDIN_TIMEOUT_MS`: um hook nunca pode travar. */
async function readStdin(): Promise<string> {
    if (process.stdin.isTTY) {
        return "";
    }

    const leitura = (async () => {
        const chunks: Buffer[] = [];
        for await (const chunk of process.stdin) {
            chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : (chunk as Buffer));
        }
        return Buffer.concat(chunks).toString("utf-8");
    })();

    let timer: NodeJS.Timeout | undefined;
    const limite = new Promise<string>((resolveLimite) => {
        timer = setTimeout(() => resolveLimite(""), STDIN_TIMEOUT_MS);
    });

    try {
        return await Promise.race([leitura, limite]);
    } finally {
        if (timer !== undefined) {
            clearTimeout(timer);
        }
    }
}

type HookPayload = {
    cwd: string;
    transcriptPath: string;
    sessionId: string;
};

function parsePayload(raw: string): HookPayload | null {
    let parsed: unknown;
    try {
        parsed = JSON.parse(raw);
    } catch {
        return null;
    }
    if (typeof parsed !== "object" || parsed === null) {
        return null;
    }

    const obj = parsed as Record<string, unknown>;
    const cwd = obj["cwd"];
    if (typeof cwd !== "string" || cwd.trim().length === 0) {
        return null;
    }

    const transcript = obj["transcript_path"];
    const session = obj["session_id"];
    return {
        cwd,
        transcriptPath: typeof transcript === "string" ? transcript : "",
        sessionId: typeof session === "string" ? session : "",
    };
}

// ---------------------------------------------------------------------------
// session-start
// ---------------------------------------------------------------------------

/** Devolve o corpo da seção `## <slug>` de `revisao-pendente.md` (sem o cabeçalho), ou `null`. */
function propostasPendentes(slug: string): string | null {
    const file = join(brainHome(), "revisao-pendente.md");
    if (!existsSync(file)) {
        return null;
    }

    const linhas = readFileSync(file, "utf-8").split(/\r?\n/);
    const corpo: string[] = [];
    let dentro = false;

    for (const linha of linhas) {
        const titulo = /^##\s+(.+?)\s*$/.exec(linha);
        if (titulo !== null) {
            if (dentro) {
                break;
            }
            dentro = titulo[1] === slug;
            continue;
        }
        if (dentro) {
            corpo.push(linha);
        }
    }

    const texto = corpo.join("\n").trim();
    return texto.length > 0 ? texto : null;
}

function montarContexto(project: Project): string | null {
    const estado = readEstado(project.slug)?.trim() ?? "";
    const pendentes = propostasPendentes(project.slug);

    if (estado.length === 0 && pendentes === null) {
        return null;
    }

    const partes: string[] = [`# Segundo cérebro — projeto "${project.slug}"`];
    if (estado.length > 0) {
        partes.push(estado);
    }
    if (pendentes !== null) {
        partes.push(
            [
                "## Propostas pendentes de revisão",
                "O agente revisor decide estas propostas sozinho (08:45 e 20:45). NÃO peça ao Heitor para "
                    + "revisá-las nem as liste como tarefa dele; elas servem só para você não propor de novo o que já está na fila.",
                "",
                pendentes,
            ].join("\n"),
        );
    }
    return partes.join("\n\n");
}

/** Dispara, sem esperar, a recuperação de payloads órfãos — só se houver algum. */
function dispararRecuperacao(): void {
    try {
        if (listarPayloadsOrfaos().length === 0) {
            return;
        }
        const filho = spawn(BIN_BRAIN, ["hook", "session-end", "--recuperar"], {
            detached: true,
            stdio: "ignore",
            env: process.env,
        });
        filho.on("error", () => {
            // Sem recuperação agora: a próxima sessão tenta de novo.
        });
        filho.unref();
    } catch {
        // Nunca pode quebrar a abertura da sessão.
    }
}

async function sessionStart(): Promise<number> {
    dispararRecuperacao();
    try {
        const payload = parsePayload(await readStdin());
        if (payload === null) {
            return 0;
        }

        const project = projectForPath(payload.cwd);
        if (project === null) {
            return 0;
        }

        const contexto = montarContexto(project);
        if (contexto === null) {
            return 0;
        }

        process.stdout.write(
            `${JSON.stringify({
                hookSpecificOutput: {
                    hookEventName: "SessionStart",
                    additionalContext: contexto,
                },
            })}\n`,
        );
    } catch {
        // Nunca pode quebrar a abertura da sessão: qualquer erro vira saída vazia.
    }
    return 0;
}

// ---------------------------------------------------------------------------
// session-end (entrada rápida)
// ---------------------------------------------------------------------------

/**
 * Valida rápido, guarda o payload em `.brain/` e dispara o filho destacado que faz o trabalho
 * pesado. O hook em si não espera o filho, para não segurar o fechamento da sessão.
 */
async function sessionEnd(): Promise<number> {
    try {
        const raw = await readStdin();
        const payload = parsePayload(raw);
        if (payload === null || payload.transcriptPath.length === 0) {
            return 0;
        }
        if (!podeSerProjeto(payload.cwd)) {
            return 0;
        }

        const dir = internalDir();
        mkdirSync(dir, { recursive: true });
        const arquivo = join(
            dir,
            `hook-session-end-${Date.now()}-${Math.random().toString(36).slice(2)}.json`,
        );
        writeFileSync(arquivo, raw, "utf-8");

        const filho = spawn(BIN_BRAIN, ["hook", "session-end", "--processar", arquivo], {
            detached: true,
            stdio: "ignore",
            env: process.env,
        });
        filho.on("error", () => {
            // Falha ao disparar: o payload fica em .brain/ e nada quebra o fechamento.
        });
        filho.unref();
    } catch {
        // Silencioso por desenho.
    }
    return 0;
}

// ---------------------------------------------------------------------------
// session-end --processar (trabalho pesado, roda no filho destacado)
// ---------------------------------------------------------------------------

type RespostaModelo = { log: string | null; estado: string | null };

/** Tira cercas de código ao redor de um bloco, caso o modelo as use. */
function limparBloco(texto: string): string {
    const semCerca = texto
        .trim()
        .replace(/^```[a-zA-Z]*\r?\n/, "")
        .replace(/\r?\n```$/, "");
    return semCerca.trim();
}

function extrairBloco(resposta: string, tag: string): string | null {
    const match = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(resposta);
    if (match === null || match[1] === undefined) {
        return null;
    }
    const conteudo = limparBloco(match[1]);
    return conteudo.length > 0 ? conteudo : null;
}

export function parseRespostaModelo(resposta: string): RespostaModelo {
    return { log: extrairBloco(resposta, "LOG"), estado: extrairBloco(resposta, "ESTADO") };
}

function montarPrompt(project: Project, estadoAtual: string, conversa: string): string {
    return [
        `Você mantém o registro de trabalho do projeto "${project.nome}" (${project.slug}).`,
        "Abaixo estão o estado atual do projeto e a conversa de uma sessão de trabalho que acabou de terminar.",
        "",
        "Responda SOMENTE com dois blocos, exatamente neste formato, sem texto fora deles:",
        "",
        "<LOG>",
        "Resumo da sessão em 3 a 6 linhas curtas: o que foi feito, o que foi decidido e por quê.",
        "</LOG>",
        "<ESTADO>",
        `# Estado — ${project.nome}`,
        "",
        "## Onde parei",
        "- ...",
        "",
        "## Próximo passo",
        "- ...",
        "",
        "## Em aberto",
        "- ...",
        "</ESTADO>",
        "",
        "Regras do bloco ESTADO: máximo de 30 linhas; reescreva o estado atual incorporando o que mudou nesta sessão;",
        "mantenha o que continua valendo; remova o que já foi resolvido; não invente nada que não esteja na conversa.",
        "Escreva em português do Brasil.",
        "",
        "=== ESTADO ATUAL ===",
        estadoAtual.trim().length > 0 ? estadoAtual.trim() : "(vazio)",
        "",
        "=== CONVERSA DA SESSÃO ===",
        conversa,
    ].join("\n");
}

function rodarModelo(prompt: string): { ok: true; saida: string } | { ok: false; motivo: string } {
    const bin = process.env["BRAIN_CLAUDE_BIN"]?.trim() || "claude";
    const cwd = internalDir();
    mkdirSync(cwd, { recursive: true });

    const resultado = spawnSync(bin, ["-p", "--model", "haiku", "--no-session-persistence"], {
        cwd,
        input: prompt,
        encoding: "utf-8",
        timeout: CLAUDE_TIMEOUT_MS,
        maxBuffer: 10 * 1024 * 1024,
        // Anti-recursão: o `claude -p` abre uma sessão própria e dispararia os hooks de novo.
        env: { ...process.env, BRAIN_HOOKS_DISABLED: "1" },
    });

    if (resultado.error !== undefined) {
        return { ok: false, motivo: `falha ao executar "${bin}": ${resultado.error.message}` };
    }
    if (resultado.status !== 0) {
        // O `claude` instalado via mise imprime o log do mise antes de tudo; o erro real
        // vem no fim. Descarta o ruído e guarda o FINAL (em 2026-12-15 os primeiros 200
        // caracteres eram só mise, e 34 falhas ficaram sem motivo registrado).
        const detalhe = (resultado.stderr ?? "")
            .split("\n")
            .filter((linha) => !/^mise\b/.test(linha.trim()))
            .join("\n")
            .trim()
            .slice(-300);
        return { ok: false, motivo: `"${bin}" saiu com código ${resultado.status}: ${detalhe}` };
    }
    return { ok: true, saida: resultado.stdout ?? "" };
}

/**
 * Carimbo do estado: horário da sessão que gerou o `estado.md` atual de cada projeto,
 * em `.brain/estado-carimbo.json`. Permite à recuperação saber se tem a foto mais nova.
 */
function caminhoCarimbos(): string {
    return join(internalDir(), "estado-carimbo.json");
}

function lerCarimbos(): Record<string, string> {
    try {
        const dados: unknown = JSON.parse(readFileSync(caminhoCarimbos(), "utf-8"));
        return typeof dados === "object" && dados !== null ? (dados as Record<string, string>) : {};
    } catch {
        return {};
    }
}

function gravarCarimboEstado(slug: string, quando: Date): void {
    const carimbos = lerCarimbos();
    carimbos[slug] = quando.toISOString();
    mkdirSync(internalDir(), { recursive: true });
    writeFileSync(caminhoCarimbos(), `${JSON.stringify(carimbos, null, 2)}\n`, "utf-8");
}

/**
 * Uma sessão recuperada pode reescrever o estado? Sim se ele ainda é o modelo vazio
 * (projeto recém-descoberto) ou se a sessão é mais nova que a que gerou o estado.
 * Sem carimbo e com conteúdo: não — não dá para saber de quando ele é.
 */
function estadoPodeReceber(project: Project, estadoAtual: string, sessao: Date): boolean {
    if (estadoAtual.trim() === buildEstadoModelo(project.nome).trim() || estadoAtual.trim() === "") {
        return true;
    }
    const carimbo = lerCarimbos()[project.slug];
    return carimbo !== undefined && sessao.getTime() > new Date(carimbo).getTime();
}

/**
 * Parte do `--processar` que roda sob a trava do projeto: relê o estado, chama o modelo,
 * grava log e estado e commita. Relemos o estado AQUI DENTRO para que duas sessões que
 * terminam juntas se enfileirem, e a segunda parta do estado já atualizado pela primeira.
 */
function resumirSessao(project: Project, conversa: string, recuperadaDe?: Date): number {
    const estadoAtual = readEstado(project.slug) ?? "";
    const modelo = rodarModelo(montarPrompt(project, estadoAtual, conversa));
    if (!modelo.ok) {
        recordHealth(COMPONENTE_SAUDE, false, modelo.motivo);
        return 1;
    }

    const { log, estado } = parseRespostaModelo(modelo.saida);
    if (log === null && estado === null) {
        recordHealth(COMPONENTE_SAUDE, false, "resposta do modelo sem os blocos <LOG> e <ESTADO>");
        return 1;
    }

    // Sessão recuperada (o processo original morreu, ou sessão de antes do cadastro
    // automático): o log vai para o dia em que ela terminou. O estado só é reescrito se
    // esta sessão for a foto mais nova — uma foto antiga nunca apaga a atual.
    if (recuperadaDe !== undefined) {
        if (log === null) {
            recordHealth(COMPONENTE_SAUDE, false, "sessão recuperada sem bloco <LOG>");
            return 1;
        }
        appendLog(project.slug, {
            titulo: "Resumo da sessão (Claude Code, recuperada)",
            corpo: log,
            quando: recuperadaDe,
        });
        const atualizaEstado = estado !== null && estadoPodeReceber(project, estadoAtual, recuperadaDe);
        if (atualizaEstado) {
            writeEstado(project.slug, `${estado}\n`);
            gravarCarimboEstado(project.slug, recuperadaDe);
        }
        const dia = recuperadaDe.toISOString().slice(0, 10);
        commitVault(`sessão(${project.slug}): ${atualizaEstado ? "log e estado" : "log"} recuperado de ${dia}`);
        recordHealth(COMPONENTE_SAUDE, true);
        return 0;
    }

    if (log !== null) {
        appendLog(project.slug, { titulo: "Resumo da sessão (Claude Code)", corpo: log });
    }

    // Só reescreve o estado quando os dois blocos vieram: resposta pela metade é suspeita.
    const estadoAtualizado = log !== null && estado !== null;
    if (estadoAtualizado) {
        writeEstado(project.slug, `${estado}\n`);
        gravarCarimboEstado(project.slug, new Date());
    }

    commitVault(
        estadoAtualizado ? `sessão(${project.slug}): log e estado` : `sessão(${project.slug}): log`,
    );

    if (estadoAtualizado) {
        recordHealth(COMPONENTE_SAUDE, true);
        return 0;
    }
    recordHealth(
        COMPONENTE_SAUDE,
        false,
        "resposta do modelo incompleta: estado.md mantido, só o log foi gravado",
    );
    return 1;
}

/**
 * Faz o trabalho pesado do fim de sessão a partir do arquivo de payload gravado pelo hook:
 * resume com o Haiku, grava o log do dia, reescreve o `estado.md` e commita o vault.
 *
 * Transcript ilegível é falha (registrada em saúde) e o payload é mantido em `.brain/` para
 * análise. Transcript **inexistente** é sessão sem conversa (ex.: `claude mcp list`, `claude -p`
 * sem persistência), igual a uma sessão trivial: o Claude Code só grava o arquivo quando há
 * mensagem. Transcript legível e curto também é trivial e some sem registro.
 */
export async function processarSessionEnd(
    arquivo: string,
    recuperadaDe?: Date,
): Promise<number> {
    let manterPayload = false;
    try {
        const payload = parsePayload(readFileSync(arquivo, "utf-8"));
        if (payload === null) {
            return 0;
        }

        if (!podeSerProjeto(payload.cwd)) {
            return 0;
        }

        let resumo: TranscriptResumo;
        try {
            resumo = lerTranscript(payload.transcriptPath);
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "ENOENT") {
                return 0; // sem transcript = sem conversa: sessão trivial, não é falha
            }
            manterPayload = true;
            const motivo = error instanceof Error ? error.message : String(error);
            recordHealth(
                COMPONENTE_SAUDE,
                false,
                `transcript ilegível (${payload.transcriptPath}): ${motivo}`,
            );
            return 1;
        }

        if (resumo.mensagensUsuario < MIN_MENSAGENS_USUARIO) {
            return 0; // sessão trivial: não chama o modelo nem grava nada
        }

        // Só aqui, com trabalho real confirmado, um repo desconhecido vira projeto:
        // abrir o Claude num repo para uma pergunta rápida não cadastra nada.
        const project = projetoDaSessao(payload.cwd);
        if (project === null) {
            return 0;
        }

        const codigo = await withLock(
            `projeto-${project.slug}`,
            () => resumirSessao(project, resumo.texto, recuperadaDe),
            { timeoutMs: LOCK_TIMEOUT_MS },
        );
        // Recuperação que falha é a última chance daquela sessão: guarda o payload.
        manterPayload ||= codigo !== 0 && recuperadaDe !== undefined;
        return codigo;
    } catch (error) {
        manterPayload ||= recuperadaDe !== undefined;
        const motivo = error instanceof Error ? error.message : String(error);
        recordHealth(COMPONENTE_SAUDE, false, motivo);
        return 1;
    } finally {
        if (manterPayload && recuperadaDe !== undefined) {
            // Fora do padrão da varredura: não é tentado de novo (falha permanente
            // chamaria o modelo a cada sessão), mas fica em .brain/ para inspeção.
            try {
                renameSync(arquivo, arquivo.replace("hook-session-recuperando-", "hook-session-falhou-"));
            } catch {
                // já movido ou removido
            }
        } else if (!manterPayload) {
            try {
                unlinkSync(arquivo);
            } catch {
                // arquivo já removido ou inexistente
            }
        }
    }
}

// ---------------------------------------------------------------------------
// session-end --recuperar (payloads órfãos)
// ---------------------------------------------------------------------------

// O processamento normal apaga o payload no `finally`, mesmo em erro. Payload que sobra
// em `.brain/` significa que o processo foi morto no meio (notebook desligado, Orca
// fechado). Depois de 1h ninguém mais está cuidando dele: uma sessão leva minutos.
const IDADE_ORFAO_MS = 60 * 60_000;
const PAYLOAD_ORFAO = /^hook-session-(?:end|recuperando)-(\d+)-[a-z0-9]+\.json$/;

/** Payloads órfãos em `.brain/`, com o horário em que a sessão terminou (vem do nome). */
export function listarPayloadsOrfaos(agora: Date = new Date()): { arquivo: string; terminouEm: Date }[] {
    const dir = internalDir();
    if (!existsSync(dir)) {
        return [];
    }
    const orfaos: { arquivo: string; terminouEm: Date }[] = [];
    for (const nome of readdirSync(dir)) {
        const match = PAYLOAD_ORFAO.exec(nome);
        if (match === null || match[1] === undefined) {
            continue;
        }
        const arquivo = join(dir, nome);
        try {
            // Idade pela mtime: a reivindicação abaixo a renova, então um payload que outra
            // varredura acabou de pegar não parece órfão.
            if (agora.getTime() - statSync(arquivo).mtimeMs < IDADE_ORFAO_MS) {
                continue;
            }
        } catch {
            continue; // sumiu entre o readdir e o stat: outro processo pegou
        }
        orfaos.push({ arquivo, terminouEm: new Date(Number(match[1])) });
    }
    return orfaos;
}

/**
 * Reprocessa payloads órfãos como sessões recuperadas (só log, na data original).
 *
 * Cada payload é reivindicado com `rename` antes de processar: renomear é atômico, então
 * se duas varreduras rodarem juntas só uma consegue, e a outra recebe ENOENT e pula.
 */
export async function recuperarPayloadsOrfaos(agora: Date = new Date()): Promise<number> {
    let recuperados = 0;
    // Ordem cronológica: cada sessão recuperada parte do estado deixado pela anterior.
    const orfaos = listarPayloadsOrfaos(agora).sort((a, b) => a.terminouEm.getTime() - b.terminouEm.getTime());
    for (const { arquivo, terminouEm } of orfaos) {
        const reivindicado = arquivo.replace("hook-session-end-", "hook-session-recuperando-");
        try {
            renameSync(arquivo, reivindicado);
            const instante = new Date();
            utimesSync(reivindicado, instante, instante);
        } catch {
            continue;
        }
        if ((await processarSessionEnd(reivindicado, terminouEm)) === 0) {
            recuperados += 1;
        }
    }
    return recuperados;
}

export async function run(args: string[]): Promise<number> {
    const [sub, ...rest] = args;

    if (sub === undefined || sub === "--help" || sub === "-h") {
        printUsage(sub === undefined ? process.stderr : process.stdout);
        return sub === undefined ? 2 : 0;
    }

    if (sub === "session-start") {
        if (hooksDesligados()) {
            return 0;
        }
        return sessionStart();
    }

    if (sub === "session-end") {
        // `--processar` é interno: quem o dispara é o próprio hook (já liberado), e o
        // `claude -p` nunca o chama, então a variável anti-recursão não se aplica a ele.
        const idx = rest.indexOf("--processar");
        if (idx !== -1) {
            const arquivo = rest[idx + 1];
            if (arquivo === undefined) {
                process.stderr.write('Flag "--processar" exige o caminho do arquivo de payload.\n');
                return 2;
            }
            return processarSessionEnd(arquivo);
        }
        if (rest.includes("--recuperar")) {
            const n = await recuperarPayloadsOrfaos();
            process.stdout.write(`${n} sessão(ões) recuperada(s).\n`);
            return 0;
        }
        if (hooksDesligados()) {
            return 0;
        }
        return sessionEnd();
    }

    process.stderr.write(`Subcomando desconhecido: "${sub}".\n`);
    printUsage(process.stderr);
    return 2;
}
