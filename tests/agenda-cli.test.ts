import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
    chmodSync,
    existsSync,
    mkdtempSync,
    readFileSync,
    rmSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { defaultAgendaRange, MAX_AGENDA_PAGES } from "../src/vault/agenda.js";

const REPO_ROOT = resolve(import.meta.dirname, "..");
const BIN_BRAIN = join(REPO_ROOT, "bin", "brain");

type AgendaPayload = {
    origem: "orca" | "cache" | "indisponivel";
    atualizadoEm: string | null;
    erro: string | null;
    eventos: Array<{
        data: string;
        inicio: string | null;
        fim: string | null;
        diaInteiro: boolean;
        titulo: string;
        local: string | null;
    }>;
};

function runBrain(
    args: string[],
    options: { env: NodeJS.ProcessEnv },
): { status: number | null; stdout: string; stderr: string } {
    const res = spawnSync(BIN_BRAIN, args, {
        cwd: REPO_ROOT,
        env: options.env,
        encoding: "utf-8",
    });
    return {
        status: res.status,
        stdout: res.stdout ?? "",
        stderr: res.stderr ?? "",
    };
}

function createFakeOrca(
    dir: string,
    name: string,
    opts: {
        listResponse?: unknown;
        pages?: Record<string, unknown>;
        infinitePages?: boolean;
        listExitCode?: number;
        stderrText?: string;
    } = {},
): { binPath: string; logPath: string } {
    const binPath = join(dir, `${name}.mjs`);
    const logPath = join(dir, `${name}-calls.jsonl`);
    const configPath = join(dir, `${name}-config.json`);

    writeFileSync(
        configPath,
        JSON.stringify({
            listResponse: opts.listResponse ?? { ok: true, result: { events: [] } },
            pages: opts.pages ?? null,
            infinitePages: opts.infinitePages ?? false,
            listExitCode: opts.listExitCode ?? 0,
            stderrText: opts.stderrText ?? "",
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

if (args[0] === "calendar" && args[1] === "list") {
    if (cfg.stderrText) {
        process.stderr.write(cfg.stderrText + "\\n");
    }
    const pageIdx = args.indexOf("--page");
    const pageToken = pageIdx !== -1 ? args[pageIdx + 1] : "";

    if (cfg.infinitePages) {
        const num = pageToken ? Number.parseInt(pageToken.replace("tok-", ""), 10) : 1;
        const day = String(num).padStart(2, "0");
        process.stdout.write(JSON.stringify({
            ok: true,
            result: {
                events: [
                    {
                        ref: "ev-p-" + num,
                        title: "Evento página " + num,
                        start: "2026-12-" + day + "T09:00:00-03:00",
                        end: "2026-12-" + day + "T10:00:00-03:00",
                        allDay: false,
                        status: "confirmed",
                    },
                ],
                nextPageToken: "tok-" + (num + 1),
            },
        }) + "\\n");
        process.exit(0);
    }

    if (cfg.pages !== null) {
        const resp = cfg.pages[pageToken] ?? { ok: true, result: { events: [] } };
        process.stdout.write(JSON.stringify(resp) + "\\n");
        process.exit(cfg.listExitCode);
    }

    if (cfg.listResponse !== undefined) {
        process.stdout.write(JSON.stringify(cfg.listResponse) + "\\n");
    }
    process.exit(cfg.listExitCode);
}

process.exit(2);
`;

    writeFileSync(binPath, script, "utf-8");
    chmodSync(binPath, 0o755);
    return { binPath, logPath };
}

function readCalls(logPath: string): string[][] {
    if (!existsSync(logPath)) {
        return [];
    }
    return readFileSync(logPath, "utf-8")
        .trim()
        .split("\n")
        .filter((l) => l.length > 0)
        .map((l) => (JSON.parse(l) as { args: string[] }).args);
}

describe("CLI brain agenda --json (com BRAIN_ORCA_BIN falso)", () => {
    let tempRoot: string;
    let vaultDir: string;
    let baseEnv: NodeJS.ProcessEnv;

    beforeEach(() => {
        tempRoot = mkdtempSync(join(tmpdir(), "brain-agenda-cli-"));
        vaultDir = join(tempRoot, "vault");
        baseEnv = {
            ...process.env,
            TZ: "America/Sao_Paulo",
            BRAIN_HOME: vaultDir,
        };
        assert.equal(runBrain(["init"], { env: baseEnv }).status, 0);
    });

    afterEach(() => {
        rmSync(tempRoot, { recursive: true, force: true });
    });

    it("cobre os três casos de origem: orca (fresco), cache (após falha) e indisponivel (sem cache)", () => {
        // 1. Sem Orca e sem cache → origem: "indisponivel", código 0
        const resIndisp = runBrain(
            ["agenda", "--json", "--de", "2026-12-01", "--ate", "2026-12-31"],
            {
                env: {
                    ...baseEnv,
                    BRAIN_ORCA_BIN: join(tempRoot, "orca-inexistente"),
                },
            },
        );
        assert.equal(resIndisp.status, 0, resIndisp.stderr);
        const indisp = JSON.parse(resIndisp.stdout) as AgendaPayload;
        assert.equal(indisp.origem, "indisponivel");
        assert.equal(indisp.atualizadoEm, null);
        assert.deepEqual(indisp.eventos, []);
        assert.ok(indisp.erro !== null && indisp.erro.length > 0);

        // 2. Orca respondendo → origem: "orca", grava cache em .brain/agenda-cache.json
        const fakeOk = createFakeOrca(tempRoot, "orca-ok", {
            listResponse: {
                ok: true,
                result: {
                    events: [
                        {
                            ref: "ev-1",
                            title: "FGA0265 - Economia de Energia",
                            start: "2026-12-03T08:00:00-03:00",
                            end: "2026-12-03T09:50:00-03:00",
                            allDay: false,
                            location: "FCTE - S5",
                            status: "confirmed",
                        },
                        {
                            ref: "ev-allday",
                            title: "Feriado <Campus> & Prova",
                            start: "2026-12-10",
                            end: "2026-12-11",
                            allDay: true,
                            status: "confirmed",
                        },
                        {
                            ref: "ev-cancelado",
                            title: "Cancelado não deve aparecer",
                            start: "2026-12-04T10:00:00-03:00",
                            allDay: false,
                            status: "cancelled",
                        },
                    ],
                },
            },
        });

        const resOrca = runBrain(
            ["agenda", "--json", "--de", "2026-12-01", "--ate", "2026-12-31"],
            { env: { ...baseEnv, BRAIN_ORCA_BIN: fakeOk.binPath } },
        );
        assert.equal(resOrca.status, 0, resOrca.stderr);
        const fresco = JSON.parse(resOrca.stdout) as AgendaPayload;
        assert.equal(fresco.origem, "orca");
        assert.equal(fresco.erro, null);
        assert.match(fresco.atualizadoEm ?? "", /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/);
        assert.deepEqual(fresco.eventos, [
            {
                data: "2026-12-03",
                inicio: "08:00",
                fim: "09:50",
                diaInteiro: false,
                titulo: "FGA0265 - Economia de Energia",
                local: "FCTE - S5",
            },
            {
                data: "2026-12-10",
                inicio: null,
                fim: null,
                diaInteiro: true,
                titulo: "Feriado <Campus> & Prova",
                local: null,
            },
        ]);

        // Confere os argumentos enviados ao Orca
        const calls = readCalls(fakeOk.logPath);
        assert.deepEqual(calls, [
            ["calendar", "list", "--json", "--from", "2026-12-01", "--to", "2026-12-31"],
        ]);
        assert.equal(existsSync(join(vaultDir, ".brain", "agenda-cache.json")), true);

        // 3. Orca falha depois → origem: "cache", mesmos eventos e timestamp do cache
        const fakeErr = createFakeOrca(tempRoot, "orca-err", {
            listResponse: { ok: false, error: { message: "Google account not connected" } },
            listExitCode: 1,
        });

        const resCache = runBrain(
            ["agenda", "--json", "--de", "2026-12-01", "--ate", "2026-12-31"],
            { env: { ...baseEnv, BRAIN_ORCA_BIN: fakeErr.binPath } },
        );
        assert.equal(resCache.status, 0, resCache.stderr);
        const cached = JSON.parse(resCache.stdout) as AgendaPayload;
        assert.equal(cached.origem, "cache");
        assert.equal(cached.atualizadoEm, fresco.atualizadoEm);
        assert.equal(cached.erro, "Google account not connected");
        assert.deepEqual(cached.eventos, fresco.eventos);

        // Sub-intervalo coberto pelo mês em cache também cai em origem: "cache" filtrado
        const resSub = runBrain(
            ["agenda", "--json", "--de", "2026-12-03", "--ate", "2026-12-05"],
            { env: { ...baseEnv, BRAIN_ORCA_BIN: fakeErr.binPath } },
        );
        assert.equal(resSub.status, 0, resSub.stderr);
        const subCached = JSON.parse(resSub.stdout) as AgendaPayload;
        assert.equal(subCached.origem, "cache");
        assert.equal(subCached.eventos.length, 1);
        assert.equal(subCached.eventos[0]?.data, "2026-12-03");

        // Outro mês sem cache cai em "indisponivel"
        const resOutroMes = runBrain(
            ["agenda", "--json", "--de", "2027-01-01", "--ate", "2027-01-31"],
            { env: { ...baseEnv, BRAIN_ORCA_BIN: fakeErr.binPath } },
        );
        assert.equal(resOutroMes.status, 0, resOutroMes.stderr);
        const outroMes = JSON.parse(resOutroMes.stdout) as AgendaPayload;
        assert.equal(outroMes.origem, "indisponivel");
        assert.deepEqual(outroMes.eventos, []);
    });

    it("usa do dia 1 ao último dia do mês atual por padrão e valida argumentos inválidos com código 2", () => {
        const fake = createFakeOrca(tempRoot, "orca-default", {
            listResponse: { ok: true, result: { events: [] } },
        });
        const expected = defaultAgendaRange(new Date());

        const res = runBrain(["agenda", "--json"], {
            env: { ...baseEnv, BRAIN_ORCA_BIN: fake.binPath },
        });
        assert.equal(res.status, 0, res.stderr);
        assert.deepEqual(readCalls(fake.logPath), [
            ["calendar", "list", "--json", "--from", expected.de, "--to", expected.ate],
        ]);

        // Data inválida
        const badDate = runBrain(["agenda", "--json", "--de", "2026-13-01"], { env: baseEnv });
        assert.equal(badDate.status, 2);

        // Intervalo invertido
        const inverted = runBrain(
            ["agenda", "--json", "--de", "2026-12-10", "--ate", "2026-12-01"],
            { env: baseEnv },
        );
        assert.equal(inverted.status, 2);

        // Flag desconhecida
        const unknown = runBrain(["agenda", "--foo"], { env: baseEnv });
        assert.equal(unknown.status, 2);
    });

    it("segue nextPageToken com --page e junta eventos de múltiplas páginas", () => {
        const fakePaginado = createFakeOrca(tempRoot, "orca-paginado", {
            pages: {
                "": {
                    ok: true,
                    result: {
                        events: [
                            {
                                ref: "ev-p1",
                                title: "Aula dia 2",
                                start: "2026-12-02T08:00:00-03:00",
                                end: "2026-12-02T09:50:00-03:00",
                                allDay: false,
                                status: "confirmed",
                            },
                        ],
                        nextPageToken: "token-pagina-2",
                    },
                },
                "token-pagina-2": {
                    ok: true,
                    result: {
                        events: [
                            {
                                ref: "ev-p2",
                                title: "Prova dia 15",
                                start: "2026-12-15T14:00:00-03:00",
                                end: "2026-12-15T16:00:00-03:00",
                                allDay: false,
                                location: "FCTE - S3",
                                status: "confirmed",
                            },
                        ],
                    },
                },
            },
        });

        const res = runBrain(
            ["agenda", "--json", "--de", "2026-12-01", "--ate", "2026-12-31"],
            { env: { ...baseEnv, BRAIN_ORCA_BIN: fakePaginado.binPath } },
        );
        assert.equal(res.status, 0, res.stderr);
        const payload = JSON.parse(res.stdout) as AgendaPayload;
        assert.equal(payload.origem, "orca");
        assert.equal(payload.erro, null);
        assert.deepEqual(
            payload.eventos.map((e) => `${e.data}|${e.titulo}`),
            ["2026-12-02|Aula dia 2", "2026-12-15|Prova dia 15"],
        );

        assert.deepEqual(readCalls(fakePaginado.logPath), [
            ["calendar", "list", "--json", "--from", "2026-12-01", "--to", "2026-12-31"],
            [
                "calendar",
                "list",
                "--json",
                "--from",
                "2026-12-01",
                "--to",
                "2026-12-31",
                "--page",
                "token-pagina-2",
            ],
        ]);
    });

    it("para no teto de 15 páginas, devolve os eventos coletados e marca erro 'agenda truncada'", () => {
        const fakeInfinito = createFakeOrca(tempRoot, "orca-infinito", {
            infinitePages: true,
        });

        const res = runBrain(
            ["agenda", "--json", "--de", "2026-12-01", "--ate", "2026-12-31"],
            { env: { ...baseEnv, BRAIN_ORCA_BIN: fakeInfinito.binPath } },
        );
        assert.equal(res.status, 0, res.stderr);
        const payload = JSON.parse(res.stdout) as AgendaPayload;
        assert.equal(payload.origem, "orca");
        assert.equal(payload.erro, "agenda truncada");
        assert.equal(payload.eventos.length, MAX_AGENDA_PAGES);
        assert.equal(payload.eventos[0]?.titulo, "Evento página 1");
        assert.equal(payload.eventos[MAX_AGENDA_PAGES - 1]?.titulo, `Evento página ${MAX_AGENDA_PAGES}`);

        const calls = readCalls(fakeInfinito.logPath);
        assert.equal(calls.length, MAX_AGENDA_PAGES);
        assert.equal(calls[0]?.includes("--page"), false);
        assert.deepEqual(calls[1]?.slice(-2), ["--page", "tok-2"]);
        assert.deepEqual(calls[MAX_AGENDA_PAGES - 1]?.slice(-2), ["--page", `tok-${MAX_AGENDA_PAGES}`]);
    });
});
