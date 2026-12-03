import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { acharCoordenador, acharHandle, detectarEstado, interpretarLeitura, interpretarTerminais, tirarAnsi, ultimasLinhas } from "./terminal";

const ESC = "\u001b";

describe("tirarAnsi", () => {
    it("remove cores, cursor, limpar linha e título OSC", () => {
        const bruto = `${ESC}[1;32mverde${ESC}[0m ${ESC}[2K${ESC}[10;5Hmeio${ESC}]0;titulo\u0007 fim${ESC}[?25l`;
        assert.equal(tirarAnsi(bruto), "verde meio fim");
    });

    it("troca \\r\\n por \\n e remove controle solto, mantendo tab", () => {
        assert.equal(tirarAnsi("a\r\nb\u0008\tc\u0000"), "a\nb\tc");
    });

    it("preserva texto com acento e símbolos do Claude", () => {
        assert.equal(tirarAnsi(`${ESC}[38;5;208m✻ Pensando…${ESC}[0m`), "✻ Pensando…");
    });
});

describe("ultimasLinhas", () => {
    it("corta nas últimas n e descarta vazias do fim", () => {
        assert.equal(ultimasLinhas("1\n2\n3\n4\n\n  \n", 2), "3\n4");
    });
});

describe("detectarEstado", () => {
    const ocioso = "  Pronto, mandei os workers.\n✻ Crunched for 6m 15s\n───────\n❯\n───────\n  ⏵⏵ auto mode on";
    const trabalhando = "● Lendo o repo\n\n✽ Sketching… (12s · esc to interrupt)\n\n❯\n";
    const pedido = " Bash command\n   rm -rf build\n Do you want to proceed?\n ❯ 1. Yes\n   2. No\n";

    it("parado quando não há terminal", () => {
        assert.equal(detectarEstado(null, false), "parado");
        assert.equal(detectarEstado(ocioso, false), "parado");
    });
    it("ocioso no prompt, mesmo com 'Crunched for' do turno anterior", () => {
        assert.equal(detectarEstado(ocioso, true), "ocioso");
    });
    it("trabalhando com spinner e 'esc to interrupt'", () => {
        assert.equal(detectarEstado(trabalhando, true), "trabalhando");
        assert.equal(detectarEstado("✶ Cogitando…", true), "trabalhando");
    });
    it("esperando você em pedido de permissão, e vence 'trabalhando'", () => {
        assert.equal(detectarEstado(pedido, true), "esperando");
        assert.equal(detectarEstado(`${trabalhando}\n${pedido}`, true), "esperando");
        assert.equal(detectarEstado("Continuar? (y/n)", true), "esperando");
        assert.equal(detectarEstado("Allow Claude to edit foo.ts?", true), "esperando");
    });
    it("a palavra 'Allow' sem pergunta não dispara", () => {
        assert.equal(detectarEstado("Allow lists são tratadas no settings.\n❯", true), "ocioso");
    });
    it("pedido antigo, fora das últimas linhas, não conta", () => {
        const tela = `Do you want to proceed?\n${"linha\n".repeat(40)}❯`;
        assert.equal(detectarEstado(tela, true), "ocioso");
    });
    it("funciona com ANSI no meio da tela", () => {
        assert.equal(detectarEstado(`${ESC}[1mDo you want to${ESC}[0m proceed?`, true), "esperando");
    });
});

describe("JSON do Orca", () => {
    const lista = { ok: true, result: { terminals: [
        { handle: "term_a", title: "Coordenador · heitor-docs", worktreePath: "/p/heitor-docs", connected: true },
        { handle: "term_b", title: "outro", worktreePath: "/p/x", connected: true },
        { title: "sem handle" },
    ] } };

    it("interpretarTerminais ignora entrada sem handle e JSON inesperado", () => {
        assert.deepEqual(interpretarTerminais(lista).map((t) => t.handle), ["term_a", "term_b"]);
        assert.deepEqual(interpretarTerminais({ ok: false }), []);
        assert.deepEqual(interpretarTerminais(null), []);
    });
    it("acharCoordenador casa pelo título exato", () => {
        const ts = interpretarTerminais(lista);
        assert.equal(acharCoordenador(ts, "Coordenador · heitor-docs")?.handle, "term_a");
        assert.equal(acharCoordenador(ts, "Coordenador · nada"), null);
    });
    it("interpretarLeitura junta o tail e vê terminal encerrado", () => {
        const r = interpretarLeitura({ result: { terminal: { status: "running", tail: ["a", "b"] } } });
        assert.deepEqual(r, { texto: "a\nb", rodando: true });
        assert.equal(interpretarLeitura({ result: { terminal: { status: "exited", tail: [] } } })?.rodando, false);
        assert.equal(interpretarLeitura({ result: {} }), null);
    });
    it("acharHandle varre o JSON do launch", () => {
        assert.equal(acharHandle({ result: { outcome: { kind: "terminal", terminal: { handle: "term_x-1" } } } }), "term_x-1");
        assert.equal(acharHandle({ result: { id: "abc" } }), null);
    });
});
