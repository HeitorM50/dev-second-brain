import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { coletarRetrato, Compartilhador, type Dependencias } from "./atualizacao";
import type { Projeto } from "./chat-modelo";

const A: Projeto = { slug: "a", nome: "A", status: "ativo", repo: "/p/a" };
const B: Projeto = { slug: "b", nome: "B", status: "ativo", repo: "/p/b" };

/** Orca falso: repos e terminais fixos; `trava` segura a listagem até ser liberada. */
function falso(trava?: Promise<void>): Dependencias {
    return {
        orca: async (args) => {
            if (args[0] === "repo") return { codigo: 0, stdout: JSON.stringify({ result: { repos: [{ path: "/p/a" }, { path: "/p/b" }] } }), stderr: "" };
            if (args[0] === "terminal" && args[1] === "list") {
                await trava;
                const ts = [
                    { handle: "term_a", title: "Coordenador · a", worktreePath: "/p/a", connected: true },
                    { handle: "term_b", title: "Coordenador · b", worktreePath: "/p/b", connected: true },
                ];
                return { codigo: 0, stdout: JSON.stringify({ result: { terminals: ts } }), stderr: "" };
            }
            return { codigo: 0, stdout: JSON.stringify({ result: { terminal: { status: "running", tail: ["❯"] } } }), stderr: "" };
        },
        lerRuns: async () => [],
    };
}

describe("coletarRetrato", () => {
    it("cada projeto recebe o terminal do próprio Coordenador", async () => {
        assert.equal((await coletarRetrato(A, null, falso(), 60)).terminal?.handle, "term_a");
        assert.equal((await coletarRetrato(B, null, falso(), 60)).terminal?.handle, "term_b");
    });
    it("erro do Orca vira retrato parado com mensagem", async () => {
        const r = await coletarRetrato(A, null, { orca: async () => ({ codigo: 1, stdout: "", stderr: "x" }), lerRuns: async () => [] }, 60);
        assert.equal(r.estado, "parado");
        assert.match(r.erro, /Orca não respondeu/);
    });
});

describe("Compartilhador (troca de projeto durante a atualização)", () => {
    it("mesma chave reaproveita a promessa; chave diferente inicia outra", async () => {
        let soltar!: () => void;
        const trava = new Promise<void>((ok) => (soltar = ok));
        const dep = falso(trava);
        const comp = new Compartilhador<string | null>();
        let chamadas = 0;
        const coleta = (p: Projeto) => () => {
            chamadas++;
            return coletarRetrato(p, null, dep, 60).then((r) => r.terminal?.handle ?? null);
        };
        const a1 = comp.executar("a", coleta(A));
        const a2 = comp.executar("a", coleta(A));
        const b = comp.executar("b", coleta(B)); // troca de A para B com A ainda em curso
        soltar();
        assert.equal(chamadas, 2);
        assert.equal(a1, a2);
        assert.equal(await a1, "term_a");
        // O ponto do bug: quem esperava por B não pode receber o resultado de A.
        assert.equal(await b, "term_b");
    });
    it("a coleta de A terminando não apaga a de B em curso", async () => {
        const comp = new Compartilhador<number>();
        let soltarA!: () => void;
        const pa = comp.executar("a", () => new Promise<number>((ok) => (soltarA = () => ok(1))));
        let n = 0;
        const pb = comp.executar("b", async () => ++n);
        soltarA();
        await pa;
        await pb;
        assert.equal(await comp.executar("b", async () => ++n), 2); // B já terminou: nova coleta
    });
});
