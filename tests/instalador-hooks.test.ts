// Testes da mescla de hooks (scripts/install/mesclar-hooks.ts), sem passar pelo install.sh.
// Cobrem os casos de borda que o teste de fluxo não alcança com facilidade.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";

import { escaparParaShell, executar, mesclar, remover } from "../scripts/install/mesclar-hooks.js";

const REPO_ROOT = resolve(import.meta.dirname, "..");
const MODELO = join(REPO_ROOT, "scripts", "install", "claude-hooks.json");
const REPO_FALSO = "/opt/dev-second-brain";

type Grupo = { matcher?: string; hooks: { type: string; command: string; timeout?: number }[] };

const modelo: Record<string, Grupo[]> = {
    SessionStart: [{ hooks: [{ type: "command", command: `${REPO_FALSO}/bin/brain hook session-start`, timeout: 10 }] }],
    SessionEnd: [{ hooks: [{ type: "command", command: `${REPO_FALSO}/bin/brain hook session-end`, timeout: 10 }] }],
};

const hookDoOrca: Grupo = {
    matcher: "",
    hooks: [{ type: "command", command: 'node "/orca/claude-hook.js" --event SessionStart --token abc' }],
};

describe("mesclar-hooks", () => {
    let pasta: string;
    let settings: string;

    beforeEach(() => {
        pasta = mkdtempSync(join(tmpdir(), "brain-hooks-"));
        settings = join(pasta, ".claude", "settings.json");
    });

    afterEach(() => {
        rmSync(pasta, { recursive: true, force: true });
    });

    it("acrescenta depois do que já existe e não repete na segunda vez", () => {
        const original = { hooks: { SessionStart: [hookDoOrca] } };

        const primeira = mesclar(original, modelo);
        assert.equal(primeira.adicionados.length, 2);
        const grupos = (primeira.settings["hooks"] as Record<string, Grupo[]>)["SessionStart"] ?? [];
        assert.deepEqual(grupos[0], hookDoOrca, "o hook do Orca precisa continuar em primeiro");
        assert.equal(grupos.length, 2);

        const segunda = mesclar(primeira.settings, modelo);
        assert.equal(segunda.adicionados.length, 0);
        assert.deepEqual(segunda.settings, primeira.settings);
        // e a entrada original não foi alterada no lugar
        assert.equal(original.hooks.SessionStart.length, 1);
    });

    it("não duplica quando o brain já está registrado com outro caminho", () => {
        const original = {
            hooks: {
                SessionStart: [
                    { hooks: [{ type: "command", command: "/outro/clone/bin/brain hook session-start" }] },
                ],
            },
        };

        const resultado = mesclar(original, modelo);

        assert.equal(resultado.conflitos.length, 1);
        assert.match(resultado.conflitos[0] ?? "", /outro\/clone/);
        const grupos = (resultado.settings["hooks"] as Record<string, Grupo[]>)["SessionStart"] ?? [];
        assert.equal(grupos.length, 1, "o hook de SessionStart não deve ser acrescentado de novo");
        // o de SessionEnd, que não existia, entra normalmente
        assert.equal((resultado.settings["hooks"] as Record<string, Grupo[]>)["SessionEnd"]?.length, 1);
    });

    it("remover tira só o comando do brain, mesmo dentro de um grupo compartilhado", () => {
        const compartilhado: Grupo = {
            matcher: "",
            hooks: [
                ...hookDoOrca.hooks,
                { type: "command", command: `${REPO_FALSO}/bin/brain hook session-start`, timeout: 10 },
            ],
        };
        const original = {
            otraChave: 1,
            hooks: { SessionStart: [compartilhado], Stop: [hookDoOrca] },
        };

        const { settings: depois, removidos } = remover(original, modelo);

        assert.equal(removidos.length, 1);
        assert.deepEqual(depois, {
            otraChave: 1,
            hooks: { SessionStart: [hookDoOrca], Stop: [hookDoOrca] },
        });
    });

    it("mesclar e remover num settings sem hooks voltam ao objeto original", () => {
        const original = { model: "opus" };
        const mesclado = mesclar(original, modelo).settings;
        assert.notDeepEqual(mesclado, original);
        assert.deepEqual(remover(mesclado, modelo).settings, original);
    });

    it("recusa um formato inesperado em vez de sobrescrever", () => {
        assert.throws(() => mesclar({ hooks: { SessionStart: "texto" } }, modelo), /não é uma lista/);
        assert.throws(() => mesclar({ hooks: [] }, modelo), /não é um objeto/);
    });

    it("executar: simula sem gravar, grava com backup e valida o JSON", () => {
        mkdirSync(join(pasta, ".claude"));
        const original = `${JSON.stringify({ hooks: { Stop: [hookDoOrca] } }, null, 2)}\n`;
        writeFileSync(settings, original);
        const base = { settings, modelo: MODELO, repo: REPO_FALSO, desfazer: false };

        const simulacao = executar({ ...base, aplicar: false });
        assert.match(simulacao.linhas[0] ?? "", /^\[faria\]/);
        assert.equal(readFileSync(settings, "utf-8"), original);

        const real = executar({ ...base, aplicar: true });
        assert.match(real.linhas[0] ?? "", /^\[ok\]/);
        const gravado = JSON.parse(readFileSync(settings, "utf-8")) as { hooks: Record<string, Grupo[]> };
        assert.deepEqual(gravado.hooks["Stop"], [hookDoOrca]);
        assert.equal(gravado.hooks["SessionStart"]?.[0]?.hooks[0]?.command, `${REPO_FALSO}/bin/brain hook session-start`);

        const backups = readdirSync(join(pasta, ".claude")).filter((n) => n.includes(".bak-"));
        assert.equal(backups.length, 1);
        assert.equal(readFileSync(join(pasta, ".claude", backups[0] ?? ""), "utf-8"), original);
        // nenhum temporário sobrando da escrita atômica
        assert.deepEqual(
            readdirSync(join(pasta, ".claude")).filter((n) => n.endsWith(".tmp")),
            [],
        );

        const repetida = executar({ ...base, aplicar: true });
        assert.match(repetida.linhas[0] ?? "", /^\[ok\] hooks do brain já estão/);
        assert.equal(readdirSync(join(pasta, ".claude")).filter((n) => n.includes(".bak-")).length, 1);
    });

    it("executar: JSON inválido interrompe com erro e não grava", () => {
        mkdirSync(join(pasta, ".claude"));
        writeFileSync(settings, "{ quebrado");

        assert.throws(
            () => executar({ settings, modelo: MODELO, repo: REPO_FALSO, aplicar: true, desfazer: false }),
            /não é um JSON válido/,
        );
        assert.equal(readFileSync(settings, "utf-8"), "{ quebrado");
    });
    it("escapa o caminho do repositório para o shell (espaço e aspas)", () => {
        const repo = join(pasta, `meu repo it's "aspas" $HOME`);
        mkdirSync(join(repo, "bin"), { recursive: true });
        // um "brain" de mentira: se o comando for montado errado, ele nem chega a ser executado
        writeFileSync(join(repo, "bin", "brain"), '#!/bin/sh\necho "chamado com: $*"\n', { mode: 0o755 });
        mkdirSync(join(pasta, ".claude"));
        const base = { settings, modelo: MODELO, repo, registro: join(pasta, "instalacao.json"), desfazer: false };

        const resultado = executar({ ...base, aplicar: true });
        assert.match(resultado.linhas[0] ?? "", /^\[ok\]/);

        const gravado = JSON.parse(readFileSync(settings, "utf-8")) as { hooks: Record<string, Grupo[]> };
        const comando = gravado.hooks["SessionStart"]?.[0]?.hooks[0]?.command ?? "";
        assert.equal(comando, `${escaparParaShell(repo)}/bin/brain hook session-start`);
        assert.ok(comando.startsWith("'"), "um caminho com espaço e aspas precisa vir entre aspas simples");

        // o shell entende o comando como UM executável com dois argumentos
        const rodado = spawnSync("sh", ["-c", comando], { encoding: "utf-8" });
        assert.equal(rodado.stdout.trim(), "chamado com: hook session-start", rodado.stderr);

        // e a remoção reconhece exatamente o mesmo comando
        const removido = executar({ ...base, aplicar: true, desfazer: true });
        assert.match(removido.linhas[0] ?? "", /^\[ok\] 2 hook\(s\)/);
        assert.deepEqual(JSON.parse(readFileSync(settings, "utf-8")), {});
    });

    it("caminhos simples continuam sem aspas", () => {
        assert.equal(escaparParaShell("/home/heitor/Projects/dev-second-brain"), "/home/heitor/Projects/dev-second-brain");
        assert.equal(escaparParaShell("/a b/it's"), `'/a b/it'\\''s'`);
        assert.equal(escaparParaShell(""), "''");
    });

    describe("conferência antes do rename", () => {
        const base = (): { settings: string; modelo: string; repo: string; aplicar: true; desfazer: false } => ({
            settings,
            modelo: MODELO,
            repo: REPO_FALSO,
            aplicar: true,
            desfazer: false,
        });

        it("refaz a mescla sobre o conteúdo novo se outra ferramenta escreveu no meio", () => {
            mkdirSync(join(pasta, ".claude"));
            writeFileSync(settings, `${JSON.stringify({ hooks: { Stop: [hookDoOrca] } }, null, 2)}\n`);
            const chamadas: number[] = [];

            const resultado = executar({
                ...base(),
                registro: join(pasta, "instalacao.json"),
                aoReler: (tentativa) => {
                    chamadas.push(tentativa);
                    if (tentativa === 1) {
                        // o Orca grava uma chave nova e um hook novo enquanto calculávamos
                        const atual = JSON.parse(readFileSync(settings, "utf-8")) as Record<string, unknown>;
                        atual["escritoPeloOrca"] = true;
                        (atual["hooks"] as Record<string, unknown>)["PreToolUse"] = [hookDoOrca];
                        writeFileSync(settings, `${JSON.stringify(atual, null, 2)}\n`);
                    }
                },
            });

            assert.equal(resultado.codigo, 0, resultado.linhas.join("\n"));
            assert.deepEqual(chamadas, [1, 2], "a segunda tentativa precisa passar na conferência");
            const gravado = JSON.parse(readFileSync(settings, "utf-8")) as {
                escritoPeloOrca?: boolean;
                hooks: Record<string, Grupo[]>;
            };
            assert.equal(gravado.escritoPeloOrca, true, "a escrita da outra ferramenta foi perdida");
            assert.deepEqual(gravado.hooks["PreToolUse"], [hookDoOrca]);
            assert.deepEqual(gravado.hooks["Stop"], [hookDoOrca]);
            assert.equal(gravado.hooks["SessionStart"]?.length, 1);

            // o backup guarda o conteúdo sobre o qual a mescla final foi calculada (com a escrita nova)
            const backups = readdirSync(join(pasta, ".claude")).filter((n) => n.includes(".bak-"));
            assert.equal(backups.length, 1);
            assert.match(readFileSync(join(pasta, ".claude", backups[0] ?? ""), "utf-8"), /escritoPeloOrca/);
        });

        it("aborta sem gravar se o arquivo não estabilizar em 3 tentativas", () => {
            mkdirSync(join(pasta, ".claude"));
            writeFileSync(settings, `${JSON.stringify({ hooks: { Stop: [hookDoOrca] } }, null, 2)}\n`);
            let chamadas = 0;
            const registro = join(pasta, "instalacao.json");

            const resultado = executar({
                ...base(),
                registro,
                aoReler: () => {
                    chamadas += 1;
                    const atual = JSON.parse(readFileSync(settings, "utf-8")) as Record<string, unknown>;
                    atual["contador"] = chamadas;
                    writeFileSync(settings, `${JSON.stringify(atual, null, 2)}\n`);
                },
            });

            assert.equal(resultado.codigo, 1);
            assert.equal(chamadas, 3);
            assert.match(resultado.linhas.join("\n"), /\[aviso\][^\n]*continuou mudando[^\n]*Nada foi gravado/);
            const final = readFileSync(settings, "utf-8");
            assert.doesNotMatch(final, /bin\/brain/, "nenhum hook do brain pode ter sido gravado");
            assert.match(final, /"contador": 3/, "o arquivo deve ficar como a outra ferramenta o deixou");
            assert.ok(!existsSync(registro), "o registro não pode anotar o que não foi gravado");
            assert.deepEqual(
                readdirSync(join(pasta, ".claude")).filter((n) => n.endsWith(".tmp") || n.includes(".bak-")),
                [],
            );
        });
    });

    describe("registro de propriedade", () => {
        it("só remove o que o instalador acrescentou; um hook idêntico que já existia fica", () => {
            mkdirSync(join(pasta, ".claude"));
            const jaExistia: Grupo = {
                hooks: [{ type: "command", command: `${REPO_FALSO}/bin/brain hook session-start`, timeout: 10 }],
            };
            const original = { hooks: { SessionStart: [hookDoOrca, jaExistia] } };
            writeFileSync(settings, `${JSON.stringify(original, null, 2)}\n`);
            const registro = join(pasta, "instalacao.json");
            const base = { settings, modelo: MODELO, repo: REPO_FALSO, registro };

            executar({ ...base, aplicar: true, desfazer: false });
            const anotado = JSON.parse(readFileSync(registro, "utf-8")) as {
                hooks: { entradas: { evento: string; comando: string }[] };
                backups: string[];
            };
            assert.deepEqual(anotado.hooks.entradas, [
                { evento: "SessionEnd", comando: `${REPO_FALSO}/bin/brain hook session-end` },
            ]);
            assert.equal(anotado.backups.length, 1);

            // segunda execução: nada novo, registro intacto
            const antes = readFileSync(registro, "utf-8");
            executar({ ...base, aplicar: true, desfazer: false });
            assert.equal(readFileSync(registro, "utf-8"), antes);

            executar({ ...base, aplicar: true, desfazer: true });
            assert.deepEqual(JSON.parse(readFileSync(settings, "utf-8")), original);
            const depois = JSON.parse(readFileSync(registro, "utf-8")) as Record<string, unknown>;
            assert.equal(depois["hooks"], undefined, "o registro deve esquecer o que já foi desfeito");
        });

        it("sem registro, remover só lista e não grava nada", () => {
            mkdirSync(join(pasta, ".claude"));
            const nosso: Grupo = {
                hooks: [{ type: "command", command: `${REPO_FALSO}/bin/brain hook session-start`, timeout: 10 }],
            };
            const texto = `${JSON.stringify({ hooks: { SessionStart: [nosso] } }, null, 2)}\n`;
            writeFileSync(settings, texto);

            const resultado = executar({
                settings,
                modelo: MODELO,
                repo: REPO_FALSO,
                registro: join(pasta, "nao-existe.json"),
                aplicar: true,
                desfazer: true,
            });

            assert.equal(resultado.codigo, 0);
            assert.match(resultado.linhas.join("\n"), /\[aviso\] sem registro[\s\S]*\[faria\] remover 1 hook/);
            assert.equal(readFileSync(settings, "utf-8"), texto);
            assert.deepEqual(readdirSync(join(pasta, ".claude")), ["settings.json"]);
        });
    });
});
