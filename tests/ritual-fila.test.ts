import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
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
import { readHealth } from "../src/health.js";
import {
    configPath,
    enfileirarEmail,
    enviosNoDia,
    extrairDraftId,
    listarFila,
    montarResumo,
    processarResumo,
} from "../src/vault/fila.js";
import { initVault } from "../src/vault/init.js";
import { addProject } from "../src/vault/projects.js";

const REPO_ROOT = resolve(import.meta.dirname, "..");
const BIN_BRAIN = join(REPO_ROOT, "bin", "brain");

function createFakeOrca(
    dir: string,
    mode: "ok" | "fail-draft" | "fail-send",
    logFile: string,
): string {
    const scriptPath = join(dir, `fake-orca-${mode}.mjs`);
    const body = `#!/usr/bin/env node
import { appendFileSync, readFileSync } from "node:fs";

const args = process.argv.slice(2);
let bodyContent = null;
const bodyIdx = args.indexOf("--body-file");
if (bodyIdx !== -1 && args[bodyIdx + 1]) {
  bodyContent = readFileSync(args[bodyIdx + 1], "utf-8");
}
appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ args, bodyContent }) + "\\n", "utf-8");

if (args[0] === "gmail" && args[1] === "draft") {
  if (${JSON.stringify(mode)} === "fail-draft") {
    process.stderr.write("erro simulado ao criar rascunho\\n");
    process.exit(1);
  }
  process.stdout.write(JSON.stringify({
    id: "rpc-req-999",
    ok: true,
    result: { id: "gmail:draft:fake-42" }
  }) + "\\n");
  process.exit(0);
}

if (args[0] === "gmail" && args[1] === "send") {
  if (${JSON.stringify(mode)} === "fail-send") {
    process.stderr.write("erro simulado ao enviar rascunho\\n");
    process.exit(1);
  }
  process.stdout.write(JSON.stringify({ ok: true, sent: args[2] }) + "\\n");
  process.exit(0);
}

process.stderr.write("comando inesperado: " + args.join(" ") + "\\n");
process.exit(2);
`;
    writeFileSync(scriptPath, body, "utf-8");
    chmodSync(scriptPath, 0o755);
    return scriptPath;
}

function writeEmailConfig(email: string): void {
    const path = configPath();
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, `${JSON.stringify({ email }, null, 2)}\n`, "utf-8");
}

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

describe("fila de e-mails e envio de resumo", () => {
    let tempRoot: string;
    let vaultDir: string;
    let prevBrainHome: string | undefined;
    let prevOrcaBin: string | undefined;

    beforeEach(() => {
        prevBrainHome = process.env["BRAIN_HOME"];
        prevOrcaBin = process.env["BRAIN_ORCA_BIN"];
        tempRoot = mkdtempSync(join(tmpdir(), "brain-fila-test-"));
        vaultDir = join(tempRoot, "vault");
        process.env["BRAIN_HOME"] = vaultDir;
        delete process.env["BRAIN_ORCA_BIN"];
        initVault();
    });

    afterEach(() => {
        if (prevBrainHome === undefined) {
            delete process.env["BRAIN_HOME"];
        } else {
            process.env["BRAIN_HOME"] = prevBrainHome;
        }
        if (prevOrcaBin === undefined) {
            delete process.env["BRAIN_ORCA_BIN"];
        } else {
            process.env["BRAIN_ORCA_BIN"] = prevOrcaBin;
        }
        rmSync(tempRoot, { recursive: true, force: true });
    });

    it("fila vazia não envia nada e não chama o Orca", () => {
        const logFile = join(tempRoot, "orca-vazia.log");
        process.env["BRAIN_ORCA_BIN"] = createFakeOrca(tempRoot, "ok", logFile);
        writeEmailConfig("usuario@exemplo.invalid");

        const res = processarResumo({
            enviar: true,
            agora: new Date(2026, 11, 2, 12, 0, 0),
        });

        assert.equal(res.enviado, false);
        assert.equal(res.motivo, "fila-vazia");
        assert.equal(res.itensCount, 0);
        assert.equal(existsSync(logFile), false);
        assert.equal(enviosNoDia(new Date(2026, 11, 2, 12, 0, 0)), 0);
        assert.equal(readHealth()["email"]?.ok, true);
    });

    it("agrupa itens por projeto, formata assunto manhã/tarde e inclui link para Início.md", () => {
        const repoDir = join(tempRoot, "repo-ic");
        mkdirSync(repoDir, { recursive: true });
        addProject({
            slug: "heitor-docs",
            nome: "Iniciação científica",
            repo: repoDir,
            reuniao: "terça",
        });

        enfileirarEmail({
            projeto: "heitor-docs",
            assunto: "Rascunho pronto",
            corpo: "Revise o roadmap da semana.",
            agora: new Date(2026, 11, 2, 7, 15, 0),
        });
        enfileirarEmail({
            assunto: "Aviso geral",
            corpo: "Lembrete solto.",
            agora: new Date(2026, 11, 2, 9, 0, 0),
        });

        const itens = listarFila();
        assert.equal(itens.length, 2);

        const manha = montarResumo(itens, new Date(2026, 11, 2, 12, 0, 0));
        assert.equal(manha.assunto, "Segundo cérebro · 02/12 manhã");
        assert.match(manha.corpo, /\[Iniciação científica \(heitor-docs\)\]/);
        assert.match(manha.corpo, /- Rascunho pronto/);
        assert.match(manha.corpo, /\[Geral\]/);
        assert.match(manha.corpo, /- Aviso geral/);
        assert.match(manha.corpo, /obsidian:\/\/open\?vault=vault&file=In%C3%ADcio\.md/);

        const tarde = montarResumo(itens, new Date(2026, 11, 2, 19, 0, 0));
        assert.equal(tarde.assunto, "Segundo cérebro · 02/12 tarde");
    });

    it("extrai o draft-id correto mesmo dentro do envelope RPC do Orca", () => {
        const rpcJson = JSON.stringify({
            id: "rpc-uuid-nao-e-draft",
            ok: true,
            result: { id: "gmail:draft:r-987654" },
        });
        assert.equal(extrairDraftId(rpcJson), "gmail:draft:r-987654");

        const flatJson = JSON.stringify({ draftId: "gmail:draft:flat-1" });
        assert.equal(extrairDraftId(flatJson), "gmail:draft:flat-1");
    });

    it("falha com mensagem clara sem config.json, preserva a fila e registra saúde como falha", () => {
        const logFile = join(tempRoot, "orca-sem-config.log");
        process.env["BRAIN_ORCA_BIN"] = createFakeOrca(tempRoot, "ok", logFile);

        enfileirarEmail({
            projeto: "ic",
            assunto: "Teste sem config",
            corpo: "corpo",
            agora: new Date(2026, 11, 2, 11, 0, 0),
        });

        assert.throws(
            () =>
                processarResumo({
                    enviar: true,
                    agora: new Date(2026, 11, 2, 12, 0, 0),
                }),
            /config\.json|Configuração de e-mail não encontrada/i,
        );

        assert.equal(listarFila().length, 1);
        assert.equal(existsSync(logFile), false);
        assert.equal(readHealth()["email"]?.ok, false);
    });

    it("respeita o teto de 2 envios por dia e libera novamente no dia seguinte", () => {
        const logFile = join(tempRoot, "orca-teto.log");
        process.env["BRAIN_ORCA_BIN"] = createFakeOrca(tempRoot, "ok", logFile);
        writeEmailConfig("destinatario@exemplo.invalid");

        const dia1Manha = new Date(2026, 11, 2, 12, 0, 0);
        const dia1Tarde = new Date(2026, 11, 2, 19, 0, 0);
        const dia1Noite = new Date(2026, 11, 2, 21, 0, 0);
        const dia2Manha = new Date(2026, 11, 3, 12, 0, 0);

        // Envio #1 (12h)
        enfileirarEmail({ assunto: "Item 1", corpo: "C1", agora: dia1Manha });
        const r1 = processarResumo({ enviar: true, agora: dia1Manha });
        assert.equal(r1.enviado, true);
        assert.equal(r1.draftId, "gmail:draft:fake-42");
        assert.equal(r1.enviosHoje, 1);
        assert.equal(listarFila().length, 0);

        // Envio #2 (19h)
        enfileirarEmail({ assunto: "Item 2", corpo: "C2", agora: dia1Tarde });
        const r2 = processarResumo({ enviar: true, agora: dia1Tarde });
        assert.equal(r2.enviado, true);
        assert.equal(r2.enviosHoje, 2);
        assert.equal(listarFila().length, 0);

        // Tentativa #3 no mesmo dia: bloqueada pelo teto, item permanece na fila
        enfileirarEmail({ assunto: "Item 3", corpo: "C3", agora: dia1Noite });
        const r3 = processarResumo({ enviar: true, agora: dia1Noite });
        assert.equal(r3.enviado, false);
        assert.equal(r3.motivo, "limite-diario");
        assert.equal(r3.enviosHoje, 2);
        assert.equal(listarFila().length, 1);

        // Apenas 2 envios ocorreram (2x draft + 2x send = 4 chamadas ao fake orca)
        const chamadasDia1 = readFileSync(logFile, "utf-8").trim().split("\n");
        assert.equal(chamadasDia1.length, 4);
        const primeiraChamada = JSON.parse(chamadasDia1[0] ?? "{}") as {
            args: string[];
            bodyContent: string;
        };
        assert.deepEqual(primeiraChamada.args.slice(0, 6), [
            "gmail",
            "draft",
            "--to",
            "destinatario@exemplo.invalid",
            "--subject",
            "Segundo cérebro · 02/12 manhã",
        ]);
        assert.match(primeiraChamada.bodyContent, /Item 1/);

        const segundaChamada = JSON.parse(chamadasDia1[1] ?? "{}") as { args: string[] };
        assert.deepEqual(segundaChamada.args, ["gmail", "send", "gmail:draft:fake-42"]);

        // No dia seguinte, o item #3 é enviado normalmente
        const r4 = processarResumo({ enviar: true, agora: dia2Manha });
        assert.equal(r4.enviado, true);
        assert.equal(r4.enviosHoje, 1);
        assert.equal(listarFila().length, 0);
        assert.equal(readHealth()["email"]?.ok, true);
    });

    it("preserva a fila e não incrementa envios quando o Orca falha no draft ou no send", () => {
        writeEmailConfig("destinatario@exemplo.invalid");
        const agora = new Date(2026, 11, 2, 12, 0, 0);

        enfileirarEmail({ projeto: "ic", assunto: "Importante", corpo: "Não perder", agora });

        // Caso 1: falha no `orca gmail draft`
        const logFailDraft = join(tempRoot, "orca-fail-draft.log");
        process.env["BRAIN_ORCA_BIN"] = createFakeOrca(tempRoot, "fail-draft", logFailDraft);
        assert.throws(() => processarResumo({ enviar: true, agora }), /Falha ao criar rascunho/i);
        assert.equal(listarFila().length, 1);
        assert.equal(enviosNoDia(agora), 0);
        assert.equal(readHealth()["email"]?.ok, false);

        // Caso 2: draft funciona, mas `orca gmail send` falha
        const logFailSend = join(tempRoot, "orca-fail-send.log");
        process.env["BRAIN_ORCA_BIN"] = createFakeOrca(tempRoot, "fail-send", logFailSend);
        assert.throws(() => processarResumo({ enviar: true, agora }), /Falha ao enviar rascunho/i);
        assert.equal(listarFila().length, 1);
        assert.equal(enviosNoDia(agora), 0);
        assert.equal(readHealth()["email"]?.ok, false);
    });

    it("CLI `brain fila add` e `brain resumo --dry-run` / `--enviar` funcionam ponta a ponta", () => {
        const logFile = join(tempRoot, "orca-cli.log");
        const fakeOrca = createFakeOrca(tempRoot, "ok", logFile);
        writeEmailConfig("cli-teste@exemplo.invalid");

        const env: NodeJS.ProcessEnv = {
            ...process.env,
            BRAIN_HOME: vaultDir,
            BRAIN_ORCA_BIN: fakeOrca,
        };

        const addRes = runBrain(
            ["fila", "add", "--assunto", "Revisar PR", "--projeto", "meu-proj"],
            { env, input: "Corpo vindo do stdin.\nSegunda linha.\n" },
        );
        assert.equal(addRes.status, 0, addRes.stderr);
        assert.ok(addRes.stdout.trim().length > 0);

        // --dry-run não envia nem remove da fila
        const dryRes = runBrain(["resumo", "--enviar", "--dry-run"], { env });
        assert.equal(dryRes.status, 0, dryRes.stderr);
        assert.match(dryRes.stdout, /\[dry-run\]/);
        assert.match(dryRes.stdout, /Revisar PR/);
        assert.equal(existsSync(logFile), false);
        assert.equal(listarFila().length, 1);

        // --enviar de fato envia e esvazia a fila
        const sendRes = runBrain(["resumo", "--enviar"], { env });
        assert.equal(sendRes.status, 0, sendRes.stderr);
        assert.match(sendRes.stdout, /Resumo enviado para cli-teste@exemplo\.invalid/);
        assert.equal(listarFila().length, 0);
    });
});
