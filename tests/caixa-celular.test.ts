import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
    appendFileSync,
    chmodSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    rmSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import {
    computeCaixaId,
    formatLocalIsoDate,
    listarPendenciasAte,
    parseCaixaMarkdown,
} from "../src/vault/caixa.js";

const REPO_ROOT = resolve(import.meta.dirname, "..");
const BIN_BRAIN = join(REPO_ROOT, "bin", "brain");

function runBrain(
    args: string[],
    options: { env: NodeJS.ProcessEnv; input?: string },
): { status: number | null; stdout: string; stderr: string } {
    const res = spawnSync(BIN_BRAIN, args, {
        cwd: REPO_ROOT,
        env: options.env,
        input: options.input,
        encoding: "utf-8",
    });
    return {
        status: res.status,
        stdout: res.stdout ?? "",
        stderr: res.stderr ?? "",
    };
}

/** Cria um binário falso de `orca` em Node (sem chamar o Orca real) que registra todas as chamadas. */
function createFakeOrca(
    dir: string,
    opts: {
        listResponse?: unknown;
        listExitCode?: number;
        createExitCode?: number;
        createError?: string;
    } = {},
): { binPath: string; logPath: string } {
    const binPath = join(dir, "fake-orca.mjs");
    const logPath = join(dir, "fake-orca-calls.jsonl");
    const configPath = join(dir, "fake-orca-config.json");

    writeFileSync(
        configPath,
        JSON.stringify({
            listResponse: opts.listResponse ?? { ok: true, result: { events: [] } },
            listExitCode: opts.listExitCode ?? 0,
            createExitCode: opts.createExitCode ?? 0,
            createError: opts.createError ?? "",
        }),
        "utf-8",
    );

    const script = `#!/usr/bin/env node
import { appendFileSync, readFileSync } from "node:fs";

const args = process.argv.slice(2);
const logPath = ${JSON.stringify(logPath)};
const configPath = ${JSON.stringify(configPath)};
const cfg = JSON.parse(readFileSync(configPath, "utf-8"));

appendFileSync(logPath, JSON.stringify({ args }) + "\\n", "utf-8");

if (args[0] === "calendar" && args[1] === "create") {
    if (cfg.createExitCode !== 0) {
        if (cfg.createError) process.stderr.write(cfg.createError + "\\n");
        process.exit(cfg.createExitCode);
    }
    const bodyIdx = args.indexOf("--body");
    const body = bodyIdx !== -1 ? args[bodyIdx + 1] : "sem-body";
    const eventId = "calendar:teste@local:event:" + Buffer.from(body).toString("hex").slice(0, 12);
    process.stdout.write(JSON.stringify({ ok: true, result: { ref: eventId } }) + "\\n");
    process.exit(0);
}

if (args[0] === "calendar" && args[1] === "list") {
    if (cfg.listResponse !== undefined) {
        process.stdout.write(JSON.stringify(cfg.listResponse) + "\\n");
    }
    process.exit(cfg.listExitCode);
}

process.stderr.write("Comando falso não suportado: " + args.join(" ") + "\\n");
process.exit(2);
`;

    writeFileSync(binPath, script, "utf-8");
    chmodSync(binPath, 0o755);
    return { binPath, logPath };
}

function readFakeOrcaCalls(logPath: string): string[][] {
    if (!existsSync(logPath)) {
        return [];
    }
    return readFileSync(logPath, "utf-8")
        .trim()
        .split("\n")
        .filter((l) => l.length > 0)
        .map((l) => (JSON.parse(l) as { args: string[] }).args);
}

describe("parser da caixa e pendências com data", () => {
    it("analisa linhas com e sem prefixo, ignora títulos/vazios/comentários HTML multilinha e mantém hash estável", () => {
        const md = [
            "# Caixa de entrada",
            "",
            "<!-- comentário de uma linha ignorado -->",
            "<!--",
            "comentário HTML de várias linhas",
            "- 2026-12-02 11:00 · isto não deve virar pendência",
            "outra linha dentro do comentário",
            "-->",
            "- 2026-12-02 14:30 · entregar relatório da IC sexta",
            "2026-12-02 · revisar PR do grupo",
            "- comprar café",
            "ligar para o dentista",
            "---",
            "",
        ].join("\n");

        const items = parseCaixaMarkdown(md);
        assert.equal(items.length, 4);

        assert.equal(items[0]?.texto, "entregar relatório da IC sexta");
        assert.equal(items[0]?.quando, "2026-12-02 14:30");
        assert.equal(items[0]?.id, computeCaixaId("entregar relatório da IC sexta", "2026-12-02 14:30"));

        assert.equal(items[1]?.texto, "revisar PR do grupo");
        assert.equal(items[1]?.quando, "2026-12-02");

        assert.equal(items[2]?.texto, "comprar café");
        assert.equal(items[2]?.quando, null);

        assert.equal(items[3]?.texto, "ligar para o dentista");
        assert.equal(items[3]?.quando, null);
    });

    it("listarPendenciasAte lê dd/mm/AAAA preservando o ano explícito e mantém retrocompatibilidade com dd/mm", () => {
        const tempRoot = mkdtempSync(join(tmpdir(), "brain-pend-parse-"));
        const prevHome = process.env["BRAIN_HOME"];
        process.env["BRAIN_HOME"] = tempRoot;
        try {
            writeFileSync(
                join(tempRoot, "pendencias.md"),
                [
                    "# Pendências",
                    "",
                    "## heitor-docs",
                    "",
                    "- [ ] Atrasada ano explícito (📅 15/11/2025)",
                    "- [ ] Atrasada legado (📅 30/12)",
                    "- [ ] Hoje com ano e hora (📅 31/12/2026 15:00)",
                    "- [ ] Amanhã ano novo legado (📅 01/01)",
                    "- [ ] Mesmo dia/mês mas ano futuro (📅 31/12/2028)",
                    "- [ ] Depois de amanhã (📅 02/01/2027)",
                    "- [x] Já concluída hoje (📅 31/12/2026)",
                    "- [ ] Sem data",
                    "",
                    "## Pessoal",
                    "",
                    "- [ ] Pagar conta (📅 31/12 09:00)",
                    "",
                ].join("\n"),
                "utf-8",
            );

            const ref = new Date(2026, 11, 31, 10, 0, 0); // 2026-12-31
            const list = listarPendenciasAte("2027-01-01", ref);

            assert.deepEqual(
                list.map((p) => `${p.secao}|${p.titulo}|${p.data}|${p.hora ?? ""}`),
                [
                    "heitor-docs|Atrasada ano explícito|2025-11-15|",
                    "heitor-docs|Atrasada legado|2026-12-30|",
                    "Pessoal|Pagar conta|2026-12-31|09:00",
                    "heitor-docs|Hoje com ano e hora|2026-12-31|15:00",
                    "heitor-docs|Amanhã ano novo legado|2027-01-01|",
                ],
            );
        } finally {
            if (prevHome === undefined) {
                delete process.env["BRAIN_HOME"];
            } else {
                process.env["BRAIN_HOME"] = prevHome;
            }
            rmSync(tempRoot, { recursive: true, force: true });
        }
    });
});

describe("CLI brain caixa (com BRAIN_ORCA_BIN falso)", () => {
    let tempRoot: string;
    let vaultDir: string;
    let fakeOrca: { binPath: string; logPath: string };
    let env: NodeJS.ProcessEnv;

    beforeEach(() => {
        tempRoot = mkdtempSync(join(tmpdir(), "brain-caixa-cli-"));
        vaultDir = join(tempRoot, "vault");
        fakeOrca = createFakeOrca(tempRoot);
        env = {
            ...process.env,
            BRAIN_HOME: vaultDir,
            BRAIN_ORCA_BIN: fakeOrca.binPath,
        };

        assert.equal(runBrain(["init"], { env }).status, 0);
        const repoIc = join(tempRoot, "repos", "heitor-docs");
        mkdirSync(repoIc, { recursive: true });
        assert.equal(
            runBrain(
                ["projetos", "add", "heitor-docs", "--nome", "Iniciação científica", "--repo", repoIc],
                { env },
            ).status,
            0,
        );
    });

    afterEach(() => {
        rmSync(tempRoot, { recursive: true, force: true });
    });

    it("detecta linhas novas vs já processadas, lida com arquivo editado à mão e reordenado", () => {
        // Caixa inicial só tem "# Caixa de entrada" → sem novidade (exit 1)
        const emptyCheck = runBrain(["caixa", "tem-novidade"], { env });
        assert.equal(emptyCheck.status, 1);

        const caixaFile = join(vaultDir, "caixa.md");
        appendFileSync(
            caixaFile,
            [
                "- 2026-12-02 10:00 · enviar resumo para o orientador sexta",
                "comprar filtro de café",
                "",
            ].join("\n"),
            "utf-8",
        );

        assert.equal(runBrain(["caixa", "tem-novidade"], { env }).status, 0);

        const pendRes = runBrain(["caixa", "pendentes", "--json"], { env });
        assert.equal(pendRes.status, 0, pendRes.stderr);
        const payload = JSON.parse(pendRes.stdout) as {
            pendentes: Array<{ id: string; texto: string; quando: string | null }>;
            projetos: Array<{ slug: string; nome: string; status: string }>;
        };
        assert.equal(payload.pendentes.length, 2);
        assert.equal(payload.projetos.length, 1);
        assert.equal(payload.projetos[0]?.slug, "heitor-docs");
        assert.equal(payload.projetos[0]?.nome, "Iniciação científica");

        // Aplica as duas linhas
        const [item1, item2] = payload.pendentes;
        assert.ok(item1 !== undefined && item2 !== undefined);
        const aplicarRes = runBrain(["caixa", "aplicar"], {
            env,
            input: JSON.stringify([
                {
                    id: item1.id,
                    projeto: "heitor-docs",
                    titulo: "Enviar resumo para o orientador",
                    data: "2026-12-04",
                },
                {
                    id: item2.id,
                    projeto: null,
                    titulo: "Comprar filtro de café",
                },
            ]),
        });
        assert.equal(aplicarRes.status, 0, aplicarRes.stderr);

        // Depois de aplicar: não há novidade
        assert.equal(runBrain(["caixa", "tem-novidade"], { env }).status, 1);

        // Arquivo editado à mão: reordena linhas já processadas, muda cabeçalho/espaços e adiciona 1 linha nova
        writeFileSync(
            caixaFile,
            [
                "# Minha caixa editada à mão",
                "",
                "<!-- nota pessoal -->",
                "comprar filtro de café",
                "",
                "- 2026-12-02 10:00 · enviar resumo para o orientador sexta",
                "- 2026-12-02 18:15 · marcar dentista amanhã às 09:00",
                "",
            ].join("\n"),
            "utf-8",
        );

        assert.equal(runBrain(["caixa", "tem-novidade"], { env }).status, 0);
        const afterEdit = JSON.parse(
            runBrain(["caixa", "pendentes", "--json"], { env }).stdout,
        ) as {
            pendentes: Array<{ id: string; texto: string; quando: string | null }>;
        };
        assert.equal(afterEdit.pendentes.length, 1);
        assert.equal(afterEdit.pendentes[0]?.texto, "marcar dentista amanhã às 09:00");
    });

    it("aplica com e sem data, cria eventos sem duplicar ao aplicar de novo e move projeto inexistente para Pessoal com aviso", () => {
        const caixaFile = join(vaultDir, "caixa.md");
        appendFileSync(
            caixaFile,
            [
                "- 2026-12-02 09:00 · reunião IC amanhã 14h",
                "- 2026-12-02 09:05 · entregar formulário dia 05",
                "- 2026-12-02 09:10 · organizar mesa",
                "- 2026-12-02 09:15 · tarefa de projeto fantasma",
                "",
            ].join("\n"),
            "utf-8",
        );

        const pend = JSON.parse(
            runBrain(["caixa", "pendentes", "--json"], { env }).stdout,
        ) as { pendentes: Array<{ id: string; texto: string; quando: string | null }> };
        assert.equal(pend.pendentes.length, 4);

        const [pComHora, pDiaInteiro, pSemData, pInexistente] = pend.pendentes;
        assert.ok(pComHora && pDiaInteiro && pSemData && pInexistente);

        const classificacoes = [
            {
                id: pComHora.id,
                projeto: "heitor-docs",
                titulo: "Reunião IC",
                data: "2026-12-03",
                hora: "14:00",
            },
            {
                id: pDiaInteiro.id,
                projeto: "heitor-docs",
                titulo: "Entregar formulário",
                data: "2026-12-05",
            },
            {
                id: pSemData.id,
                projeto: null,
                titulo: "Organizar mesa",
            },
            {
                id: pInexistente.id,
                projeto: "projeto-que-nao-existe",
                titulo: "Tarefa órfã",
            },
        ];

        const res1 = runBrain(["caixa", "aplicar"], {
            env,
            input: JSON.stringify(classificacoes),
        });
        assert.equal(res1.status, 0, res1.stderr);
        assert.match(res1.stderr, /projeto-que-nao-existe.*Pessoal/i);

        // Verifica pendencias.md (com ano preservado em dd/mm/AAAA)
        const pendMd = readFileSync(join(vaultDir, "pendencias.md"), "utf-8");
        assert.match(pendMd, /## heitor-docs[\s\S]*- \[ \] Reunião IC \(📅 03\/12\/2026 14:00\)/);
        assert.match(pendMd, /## heitor-docs[\s\S]*- \[ \] Entregar formulário \(📅 05\/12\/2026\)/);
        assert.match(pendMd, /## Pessoal[\s\S]*- \[ \] Organizar mesa/);
        assert.match(pendMd, /## Pessoal[\s\S]*- \[ \] Tarefa órfã/);
        assert.doesNotMatch(pendMd, /## projeto-que-nao-existe/);

        // Verifica chamadas ao Orca falso (consulta list --from/--to antes de criar, e cria 2 eventos)
        const calls1 = readFakeOrcaCalls(fakeOrca.logPath);
        const listCalls1 = calls1.filter((c) => c[0] === "calendar" && c[1] === "list");
        const createCalls1 = calls1.filter((c) => c[0] === "calendar" && c[1] === "create");
        assert.equal(listCalls1.length, 2);
        assert.deepEqual(listCalls1[0], [
            "calendar",
            "list",
            "--from",
            "2026-12-03",
            "--to",
            "2026-12-03",
            "--json",
        ]);
        assert.equal(createCalls1.length, 2);

        assert.deepEqual(createCalls1[0], [
            "calendar",
            "create",
            "--title",
            "Reunião IC",
            "--start",
            "2026-12-03T14:00",
            "--duration",
            "30m",
            "--body",
            `brain:pendencia:${pComHora.id}`,
            "--json",
        ]);
        assert.deepEqual(createCalls1[1], [
            "calendar",
            "create",
            "--title",
            "Entregar formulário",
            "--start",
            "2026-12-05",
            "--all-day",
            "--body",
            `brain:pendencia:${pDiaInteiro.id}`,
            "--json",
        ]);

        // Verifica .brain/eventos.json e .brain/saude.json
        const eventos = JSON.parse(
            readFileSync(join(vaultDir, ".brain", "eventos.json"), "utf-8"),
        ) as Record<string, string>;
        assert.ok(eventos[pComHora.id]);
        assert.ok(eventos[pDiaInteiro.id]);
        assert.equal(eventos[pSemData.id], undefined);

        const saude = JSON.parse(
            readFileSync(join(vaultDir, ".brain", "saude.json"), "utf-8"),
        ) as Record<string, { ok: boolean }>;
        assert.equal(saude["caixa"]?.ok, true);

        // Aplicar de novo (inclusive simulando limpeza de caixa.json): NÃO duplica evento nem linha
        const res2 = runBrain(["caixa", "aplicar"], {
            env,
            input: JSON.stringify(classificacoes),
        });
        assert.equal(res2.status, 0, res2.stderr);
        assert.equal(
            readFakeOrcaCalls(fakeOrca.logPath).filter((c) => c[1] === "create").length,
            2,
        );

        // Mesmo se caixa.json fosse perdido, eventos.json continua impedindo duplicação no calendário
        rmSync(join(vaultDir, ".brain", "caixa.json"), { force: true });
        const res3 = runBrain(["caixa", "aplicar"], {
            env,
            input: JSON.stringify([classificacoes[0]]),
        });
        assert.equal(res3.status, 0, res3.stderr);
        assert.equal(
            readFakeOrcaCalls(fakeOrca.logPath).filter((c) => c[1] === "create").length,
            2,
        );

        // pendencias.md não duplicou a linha "Reunião IC"
        const pendMdAfter = readFileSync(join(vaultDir, "pendencias.md"), "utf-8");
        assert.equal(pendMdAfter.split("Reunião IC").length - 1, 1);

        // Commit no vault feito sem trailer de co-autor
        const gitLog = execFileSync("git", ["log", "--format=%s%n%b"], {
            cwd: vaultDir,
            encoding: "utf-8",
        });
        assert.match(gitLog, /caixa: aplica/);
        assert.doesNotMatch(gitLog, /Co-Authored-By/i);
    });

    it("reutiliza evento existente retornado por calendar list quando resposta de criação se perdeu (sem eventos.json)", () => {
        const caixaFile = join(vaultDir, "caixa.md");
        appendFileSync(caixaFile, "- 2026-12-02 11:00 · entrega importante dia 08\n", "utf-8");

        const pend = JSON.parse(
            runBrain(["caixa", "pendentes", "--json"], { env }).stdout,
        ) as { pendentes: Array<{ id: string }> };
        const itemId = pend.pendentes[0]?.id;
        assert.ok(itemId);

        const fakeComExistente = createFakeOrca(tempRoot, {
            listResponse: {
                ok: true,
                result: {
                    events: [
                        {
                            ref: "calendar:teste@local:event:ja-existia-remoto",
                            title: "Entrega importante",
                            start: "2026-12-08",
                            allDay: true,
                            description: `Notas\nbrain:pendencia:${itemId}`,
                            status: "confirmed",
                        },
                    ],
                },
            },
        });

        const res = runBrain(["caixa", "aplicar"], {
            env: { ...env, BRAIN_ORCA_BIN: fakeComExistente.binPath },
            input: JSON.stringify([
                {
                    id: itemId,
                    projeto: "heitor-docs",
                    titulo: "Entrega importante",
                    data: "2026-12-08",
                },
            ]),
        });
        assert.equal(res.status, 0, res.stderr);

        const calls = readFakeOrcaCalls(fakeComExistente.logPath);
        const listCalls = calls.filter((c) => c[0] === "calendar" && c[1] === "list");
        const createCalls = calls.filter((c) => c[0] === "calendar" && c[1] === "create");
        assert.equal(listCalls.length, 1);
        assert.deepEqual(listCalls[0], [
            "calendar",
            "list",
            "--from",
            "2026-12-08",
            "--to",
            "2026-12-08",
            "--json",
        ]);
        assert.equal(createCalls.length, 0);

        const eventos = JSON.parse(
            readFileSync(join(vaultDir, ".brain", "eventos.json"), "utf-8"),
        ) as Record<string, string>;
        assert.equal(eventos[itemId], "calendar:teste@local:event:ja-existia-remoto");
    });

    it("rejeita com aviso e sem gravar IDs que não existem em caixa.md", () => {
        const pendPath = join(vaultDir, "pendencias.md");
        const pendAntes = readFileSync(pendPath, "utf-8");

        const res = runBrain(["caixa", "aplicar"], {
            env,
            input: JSON.stringify([
                {
                    id: "id-inventado-1234",
                    projeto: "heitor-docs",
                    titulo: "Item forjado",
                    data: "2026-12-10",
                },
            ]),
        });
        assert.equal(res.status, 0);
        assert.match(res.stderr, /id-inventado-1234.*caixa/i);

        // Nada foi gravado em pendencias.md, caixa.json, eventos.json nem enviado ao Calendar
        assert.equal(readFileSync(pendPath, "utf-8"), pendAntes);
        assert.equal(existsSync(join(vaultDir, ".brain", "caixa.json")), false);
        assert.equal(existsSync(join(vaultDir, ".brain", "eventos.json")), false);
        assert.equal(readFakeOrcaCalls(fakeOrca.logPath).length, 0);
    });
});

describe("CLI brain hoje (com e sem Orca)", () => {
    let tempRoot: string;
    let vaultDir: string;

    beforeEach(() => {
        tempRoot = mkdtempSync(join(tmpdir(), "brain-hoje-cli-"));
        vaultDir = join(tempRoot, "vault");
        const initEnv = { ...process.env, BRAIN_HOME: vaultDir };
        assert.equal(runBrain(["init"], { env: initEnv }).status, 0);
    });

    afterEach(() => {
        rmSync(tempRoot, { recursive: true, force: true });
    });

    it("renderiza seção hoje com eventos de hoje/amanhã e pendências até amanhã preservando texto livre", () => {
        const agora = new Date();
        const hojeIso = formatLocalIsoDate(agora);
        const amanhaIso = formatLocalIsoDate(
            new Date(agora.getFullYear(), agora.getMonth(), agora.getDate() + 1),
        );
        const depoisIso = formatLocalIsoDate(
            new Date(agora.getFullYear(), agora.getMonth(), agora.getDate() + 5),
        );

        const dm = (iso: string): string => {
            const [, m, d] = iso.split("-");
            return `${d}/${m}`;
        };

        const fakeOrca = createFakeOrca(tempRoot, {
            listResponse: {
                ok: true,
                result: {
                    events: [
                        {
                            ref: "ev-1",
                            title: "Reunião da IC",
                            start: `${hojeIso}T10:00:00-03:00`,
                            end: `${hojeIso}T11:00:00-03:00`,
                            allDay: false,
                            location: "Sala 4",
                            status: "confirmed",
                        },
                        {
                            ref: "ev-2",
                            title: "Feriado acadêmico",
                            start: amanhaIso,
                            allDay: true,
                            status: "confirmed",
                        },
                        {
                            ref: "ev-cancelado",
                            title: "Evento cancelado",
                            start: `${hojeIso}T16:00:00-03:00`,
                            allDay: false,
                            status: "cancelled",
                        },
                    ],
                },
            },
        });

        writeFileSync(
            join(vaultDir, "pendencias.md"),
            [
                "# Pendências",
                "",
                "## heitor-docs",
                "",
                `- [ ] Revisar resumo (📅 ${dm(hojeIso)} 14:00)`,
                `- [ ] Mandar e-mail orientador (📅 ${dm(amanhaIso)})`,
                `- [ ] Tarefa distante (📅 ${dm(depoisIso)})`,
                `- [x] Tarefa já feita (📅 ${dm(hojeIso)})`,
                "",
            ].join("\n"),
            "utf-8",
        );

        const inicioPath = join(vaultDir, "Início.md");
        appendFileSync(inicioPath, "anotação livre do Heitor\n", "utf-8");

        const env = {
            ...process.env,
            BRAIN_HOME: vaultDir,
            BRAIN_ORCA_BIN: fakeOrca.binPath,
        };

        const res = runBrain(["hoje"], { env });
        assert.equal(res.status, 0, res.stderr);

        const inicio = readFileSync(inicioPath, "utf-8");
        assert.ok(inicio.includes("anotação livre do Heitor"));

        const hojeBlock =
            /<!-- brain:hoje:inicio -->([\s\S]*?)<!-- brain:hoje:fim -->/.exec(inicio)?.[1] ?? "";
        assert.match(hojeBlock, /10:00–11:00 · Reunião da IC \(Sala 4\)/);
        assert.match(hojeBlock, /dia inteiro · Feriado acadêmico/);
        assert.doesNotMatch(hojeBlock, /Evento cancelado/);
        assert.match(hojeBlock, /Revisar resumo — heitor-docs \(hoje,/);
        assert.match(hojeBlock, /Mandar e-mail orientador — heitor-docs \(amanhã,/);
        assert.doesNotMatch(hojeBlock, /Tarefa distante/);
        assert.doesNotMatch(hojeBlock, /Tarefa já feita/);
    });

    it("sem Orca ou sem Google Calendar: grava aviso em uma linha na seção hoje sem quebrar", () => {
        const agora = new Date();
        const hojeIso = formatLocalIsoDate(agora);
        const [, m, d] = hojeIso.split("-");

        writeFileSync(
            join(vaultDir, "pendencias.md"),
            `# Pendências\n\n## Pessoal\n\n- [ ] Pagar boleto (📅 ${d}/${m})\n`,
            "utf-8",
        );

        // Caso 1: binário do Orca inexistente
        const resSemBin = runBrain(["hoje"], {
            env: {
                ...process.env,
                BRAIN_HOME: vaultDir,
                BRAIN_ORCA_BIN: join(tempRoot, "orca-nao-existe"),
            },
        });
        assert.equal(resSemBin.status, 0, resSemBin.stderr);

        const inicio1 = readFileSync(join(vaultDir, "Início.md"), "utf-8");
        const block1 =
            /<!-- brain:hoje:inicio -->([\s\S]*?)<!-- brain:hoje:fim -->/.exec(inicio1)?.[1] ?? "";
        assert.match(block1, /Agenda indisponível/);
        assert.match(block1, /Pagar boleto — Pessoal \(hoje,/);

        // Caso 2: Orca responde erro de Google não conectado
        const fakeSemGoogle = createFakeOrca(tempRoot, {
            listResponse: { ok: false, error: { message: "Google account not connected" } },
            listExitCode: 1,
        });
        const resSemGoogle = runBrain(["hoje"], {
            env: {
                ...process.env,
                BRAIN_HOME: vaultDir,
                BRAIN_ORCA_BIN: fakeSemGoogle.binPath,
            },
        });
        assert.equal(resSemGoogle.status, 0, resSemGoogle.stderr);

        const inicio2 = readFileSync(join(vaultDir, "Início.md"), "utf-8");
        const block2 =
            /<!-- brain:hoje:inicio -->([\s\S]*?)<!-- brain:hoje:fim -->/.exec(inicio2)?.[1] ?? "";
        assert.match(block2, /Agenda indisponível.*Google account not connected/);
        assert.match(block2, /Pagar boleto — Pessoal \(hoje,/);
    });

    it("escapa metacaracteres Markdown e remove quebras de linha em título e local do Calendar", () => {
        const agora = new Date();
        const hojeIso = formatLocalIsoDate(agora);

        const fakeOrca = createFakeOrca(tempRoot, {
            listResponse: {
                ok: true,
                result: {
                    events: [
                        {
                            ref: "ev-inj",
                            title: "Convite ![x](https://evil.test/p.png)\n<img src=x> *a* _b_ `c` #d |e",
                            start: `${hojeIso}T10:00:00-03:00`,
                            end: `${hojeIso}T10:30:00-03:00`,
                            allDay: false,
                            location: "Sala [1](http://x)\r\n*VIP* _#2_|<br>",
                            status: "confirmed",
                        },
                    ],
                },
            },
        });

        const res = runBrain(["hoje"], {
            env: {
                ...process.env,
                TZ: "America/Sao_Paulo",
                BRAIN_HOME: vaultDir,
                BRAIN_ORCA_BIN: fakeOrca.binPath,
            },
        });
        assert.equal(res.status, 0, res.stderr);

        const inicio = readFileSync(join(vaultDir, "Início.md"), "utf-8");
        const block =
            /<!-- brain:hoje:inicio -->([\s\S]*?)<!-- brain:hoje:fim -->/.exec(inicio)?.[1] ?? "";

        // Nenhum link/imagem Markdown ou HTML cru permanece sem escape
        assert.doesNotMatch(block, /(?<!\\)!\[x\]\(/);
        assert.doesNotMatch(block, /(?<!\\)<img/);
        assert.ok(
            block.includes(
                "Convite \\!\\[x\\]\\(https://evil.test/p.png\\) \\<img src=x\\> \\*a\\* \\_b\\_ \\`c\\` \\#d \\|e",
            ),
        );
        assert.ok(
            block.includes(
                "(Sala \\[1\\]\\(http://x\\) \\*VIP\\* \\_\\#2\\_\\|\\<br\\>)",
            ),
        );
        // O evento inteiro está numa única linha (sem quebras injetadas)
        const eventLines = block.split("\n").filter((l) => l.startsWith("> - 10:00–10:30 · "));
        assert.equal(eventLines.length, 1);
    });

    it("converte instantes UTC para fuso local (TZ=America/Sao_Paulo): T02:00:00Z cai no dia anterior às 23:00", () => {
        // Calcula hoje e amanhã explicitamente no fuso America/Sao_Paulo
        const fmt = new Intl.DateTimeFormat("en-CA", {
            timeZone: "America/Sao_Paulo",
            year: "numeric",
            month: "2-digit",
            day: "2-digit",
        });
        const now = new Date();
        const hojeSp = fmt.format(now);
        const [y, m, d] = hojeSp.split("-").map((n) => Number.parseInt(n, 10));
        const amanhaSpDate = new Date(Date.UTC(y ?? 2026, (m ?? 1) - 1, (d ?? 1) + 1));
        const amanhaSp = amanhaSpDate.toISOString().slice(0, 10);

        const fakeOrca = createFakeOrca(tempRoot, {
            listResponse: {
                ok: true,
                result: {
                    events: [
                        {
                            ref: "ev-utc-madrugada",
                            title: "Deploy noturno UTC",
                            start: `${amanhaSp}T02:00:00Z`,
                            end: `${amanhaSp}T02:45:00Z`,
                            allDay: false,
                            status: "confirmed",
                        },
                    ],
                },
            },
        });

        const res = runBrain(["hoje"], {
            env: {
                ...process.env,
                TZ: "America/Sao_Paulo",
                BRAIN_HOME: vaultDir,
                BRAIN_ORCA_BIN: fakeOrca.binPath,
            },
        });
        assert.equal(res.status, 0, res.stderr);

        const inicio = readFileSync(join(vaultDir, "Início.md"), "utf-8");
        const block =
            /<!-- brain:hoje:inicio -->([\s\S]*?)<!-- brain:hoje:fim -->/.exec(inicio)?.[1] ?? "";

        const [, mesHoje, diaHoje] = hojeSp.split("-");
        assert.match(block, new RegExp(`### Agenda — hoje \\(${diaHoje}/${mesHoje}\\)`));
        assert.match(block, /- 23:00–23:45 · Deploy noturno UTC/);
        assert.doesNotMatch(block, /### Agenda — amanhã/);
    });
});

describe("CLI brain caixa com o brain-inbox (repo git remoto)", () => {
    let tempRoot: string;
    let vaultDir: string;
    let remoto: string;
    let clone: string;
    let env: NodeJS.ProcessEnv;

    // Identidade fixa só para os commits do teste (não depende do git do usuário).
    const git = (cwd: string, ...args: string[]): string =>
        execFileSync("git", ["-c", "user.name=teste", "-c", "user.email=teste@exemplo.com", ...args], {
            cwd,
            encoding: "utf-8",
            stdio: ["ignore", "pipe", "pipe"],
        });

    // Simula o Duet: cria um arquivo novo no "GitHub" e commita.
    function duetAnota(nome: string, conteudo: string): void {
        mkdirSync(join(remoto, "duet"), { recursive: true });
        writeFileSync(join(remoto, "duet", nome), conteudo, "utf-8");
        git(remoto, "add", ".");
        git(remoto, "commit", "-q", "-m", `inbox: ${nome}`);
    }

    function pendentes(): Array<{ id: string; texto: string; quando: string | null; origem?: string; projeto?: string; prazo?: string }> {
        const res = runBrain(["caixa", "pendentes", "--json"], { env });
        assert.equal(res.status, 0, res.stderr);
        return (JSON.parse(res.stdout) as { pendentes: ReturnType<typeof pendentes> }).pendentes;
    }

    beforeEach(() => {
        tempRoot = mkdtempSync(join(tmpdir(), "brain-inbox-"));
        vaultDir = join(tempRoot, "vault");
        remoto = join(tempRoot, "remoto");
        clone = join(tempRoot, "clone");
        const fakeOrca = createFakeOrca(tempRoot);
        env = { ...process.env, BRAIN_HOME: vaultDir, BRAIN_ORCA_BIN: fakeOrca.binPath };
        assert.equal(runBrain(["init"], { env }).status, 0);

        mkdirSync(remoto, { recursive: true });
        git(remoto, "init", "-q", "-b", "main");
        duetAnota("2026-12-14-1530-chatbots.md", "---\nprojeto: dev-second-brain\nprazo: 2026-12-20\n---\nConfigurar chatbots para venda\n");
        git(tempRoot, "clone", "-q", remoto, clone);
    });

    afterEach(() => {
        rmSync(tempRoot, { recursive: true, force: true });
    });

    it("desligado sem config: sincronizar sai 0 e a caixa ignora o clone", () => {
        const res = runBrain(["caixa", "sincronizar"], { env });
        assert.equal(res.status, 0);
        assert.match(res.stdout, /desligado/);
        assert.equal(runBrain(["caixa", "tem-novidade"], { env }).status, 1);
    });

    it("lê o arquivo do Duet, aplica uma vez só e puxa as ideias novas", () => {
        writeFileSync(join(vaultDir, ".brain", "config.json"), JSON.stringify({ inbox: clone }), "utf-8");

        // O clone já tem a primeira ideia: o nome do arquivo vira o "quando".
        assert.equal(runBrain(["caixa", "tem-novidade"], { env }).status, 0);
        const [item] = pendentes();
        assert.ok(item !== undefined);
        assert.equal(item.texto, "Configurar chatbots para venda");
        assert.equal(item.quando, "2026-12-14 15:30");
        assert.equal(item.origem, "duet");
        assert.equal(item.projeto, "dev-second-brain");
        assert.equal(item.prazo, "2026-12-20");

        const aplicar = runBrain(["caixa", "aplicar"], {
            env,
            input: JSON.stringify([{ id: item.id, projeto: null, titulo: "Configurar chatbots para venda" }]),
        });
        assert.equal(aplicar.status, 0, aplicar.stderr);
        assert.match(readFileSync(join(vaultDir, "pendencias.md"), "utf-8"), /Configurar chatbots para venda/);
        // Processado: não volta, mesmo com o arquivo ainda no repo (o motor nunca apaga lá).
        assert.equal(runBrain(["caixa", "tem-novidade"], { env }).status, 1);

        // Ideia nova no "GitHub" só aparece depois do sincronizar (git pull).
        duetAnota("2026-12-14-1600-artigo.md", "Escrever sobre o brain-inbox\n");
        assert.equal(runBrain(["caixa", "tem-novidade"], { env }).status, 1);
        const sync = runBrain(["caixa", "sincronizar"], { env });
        assert.equal(sync.status, 0, sync.stderr);
        assert.match(sync.stdout, /sincronizado/);
        const novos = pendentes();
        assert.equal(novos.length, 1);
        assert.equal(novos[0]?.texto, "Escrever sobre o brain-inbox");
    });

    it("pasta configurada que não é clone: sincronizar avisa e ainda sai 0", () => {
        const naoClone = join(tempRoot, "vazio");
        mkdirSync(naoClone);
        writeFileSync(join(vaultDir, ".brain", "config.json"), JSON.stringify({ inbox: naoClone }), "utf-8");
        const res = runBrain(["caixa", "sincronizar"], { env });
        assert.equal(res.status, 0);
        assert.match(res.stderr, /não é um clone git/);
    });
});
