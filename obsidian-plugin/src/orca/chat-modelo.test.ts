import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { comandos, interpretarProjetos, promptInicial, repoCadastrado, tituloCoordenador } from "./chat-modelo";

describe("projetos", () => {
    it("interpreta o contrato do motor e descarta itens inválidos", () => {
        const ps = interpretarProjetos({ projetos: [
            { slug: "heitor-docs", nome: "Iniciação científica", status: "ativo", repo: "/home/heitor/Projects/heitor-docs", ritmo: "semanal" },
            { slug: "sem-repo", nome: "x" },
            "lixo",
        ] });
        assert.equal(ps.length, 1);
        assert.equal(ps[0]?.nome, "Iniciação científica");
        assert.deepEqual(interpretarProjetos({}), []);
    });
    it("nome cai para o slug", () => {
        assert.equal(interpretarProjetos({ projetos: [{ slug: "a", repo: "/r" }] })[0]?.nome, "a");
    });
});

describe("prompt e título", () => {
    it("título do terminal", () => assert.equal(tituloCoordenador("heitor-docs"), "Coordenador · heitor-docs"));
    it("prompt inicial traz o nome, a skill e as regras", () => {
        const p = promptInicial("Iniciação científica");
        for (const trecho of ["Coordenador do projeto \"Iniciação científica\"", "/orquestrar", "ok dele", "Responda curto", "commit nem push"]) {
            assert.ok(p.includes(trecho), trecho);
        }
        assert.ok(!p.includes("Primeiro objetivo"));
    });
    it("prompt inicial leva o primeiro objetivo", () => {
        assert.ok(promptInicial("X", " fazer Y ").endsWith("Primeiro objetivo: fazer Y"));
    });
});

describe("repo e comandos", () => {
    const repos = { result: { repos: [{ path: "/home/heitor/Projects/heitor-docs" }, { path: "/home/heitor" }] } };
    it("repoCadastrado compara caminho sem barra final", () => {
        assert.equal(repoCadastrado(repos, "/home/heitor/Projects/heitor-docs/"), true);
        assert.equal(repoCadastrado(repos, "/home/heitor/Projects/outro"), false);
        assert.equal(repoCadastrado(null, "/x"), false);
    });
    it("enviar mantém o texto do usuário intacto, num único argumento", () => {
        const texto = "--enter $(rm -rf ~) \"aspas\"; `x`";
        const args = comandos.enviar("term_1", texto);
        assert.ok(args.includes(`--text=${texto}`));
        assert.equal(args.filter((a) => a.includes("rm -rf")).length, 1);
        assert.deepEqual(args.slice(-2), ["--environment", "local"]);
    });
    it("lançar usa o repo como worktree path: e o terminal como superfície", () => {
        const args = comandos.lancar("/r/p", "oi");
        assert.ok(args.includes("--worktree=path:/r/p"));
        assert.ok(args.includes("--surface") && args.includes("terminal"));
    });
});
