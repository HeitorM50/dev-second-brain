import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";

import { isSuperseded, parseFrontmatter } from "../src/frontmatter.js";
import { saveNote, type SavedNote } from "../src/notes.js";
import { initVault } from "../src/vault/init.js";
import { projectDir } from "../src/vault/paths.js";
import { addProject } from "../src/vault/projects.js";
import { aplicarRelacao, problemaNaRelacao, semAvisoDeRelacao } from "../src/vault/relacao.js";
import { validarDecisoes } from "../src/vault/revisao-agente.js";

const ANTIGA = "---\ndata: 2026-08-11\nprojeto: app\nstatus: ativo\n---\n\n# Usar bge-m3\n\n## O que ficou decidido\nbge-m3 local.\n";

describe("decisão nova muda uma antiga", () => {
    let raiz: string;
    let anterior: string | undefined;
    const caminho = () => join(projectDir("app"), "decisoes", "antiga.md");
    const ler = () => readFileSync(caminho(), "utf-8");
    const config = () => ({ sources: [projectDir("app")], writeTo: join(projectDir("app"), "decisoes") });

    beforeEach(() => {
        anterior = process.env["BRAIN_HOME"];
        raiz = mkdtempSync(join(tmpdir(), "brain-relacao-"));
        process.env["BRAIN_HOME"] = join(raiz, "vault");
        mkdirSync(join(raiz, "repo"));
        initVault();
        addProject({ slug: "app", repo: join(raiz, "repo") });
        mkdirSync(join(projectDir("app"), "decisoes"), { recursive: true });
        writeFileSync(caminho(), ANTIGA);
    });
    afterEach(() => {
        if (anterior === undefined) delete process.env["BRAIN_HOME"];
        else process.env["BRAIN_HOME"] = anterior;
        rmSync(raiz, { recursive: true, force: true });
    });

    it("substitui: a antiga vira superseded e o corpo fica intacto", () => {
        const salva = saveNote("app", config(), "Nova", "corpo", {
            relacao: { nota: "decisoes/antiga.md", tipo: "substitui" },
        }) as SavedNote;
        assert.equal(salva.aviso, undefined);
        const { meta, body } = parseFrontmatter(ler());
        assert.equal(isSuperseded(meta), true);
        assert.equal(meta.supersededBy, "nova");
        assert.equal(meta.date, "2026-08-11");
        assert.match(body, /# Usar bge-m3\n\n## O que ficou decidido\nbge-m3 local\./);
    });

    it("atualiza: a antiga continua ativa, com um aviso só, mesmo aplicada duas vezes", () => {
        const relacao = { nota: "decisoes/antiga.md", tipo: "atualiza" } as const;
        assert.equal(aplicarRelacao("app", relacao, "decisoes/q8.md"), null);
        assert.equal(aplicarRelacao("app", relacao, "decisoes/q8.md"), null);
        const { meta } = parseFrontmatter(ler());
        assert.equal(isSuperseded(meta), false);
        assert.equal(meta.status, "ativo");
        assert.equal(meta.updatedBy, "q8");
        assert.equal(ler().split("Atualizada em parte por [[projetos/app/decisoes/q8|q8]]").length - 1, 1);
    });

    it("o aviso não entra no texto indexado: a busca acha a nota como antes", () => {
        const antes = parseFrontmatter(ler()).body;
        aplicarRelacao("app", { nota: "decisoes/antiga.md", tipo: "atualiza" }, "decisoes/q8.md");
        const depois = parseFrontmatter(ler()).body;
        assert.notEqual(depois, antes);
        assert.equal(semAvisoDeRelacao(depois), antes);
    });

    it("alvo inexistente, fora do projeto ou gerado: a nota nova é salva, com aviso", () => {
        writeFileSync(join(raiz, "vault", "fora.md"), ANTIGA);
        for (const nota of ["decisoes/nao-existe.md", "../../fora.md", "decisoes/../../../fora.md", "wiki/tema.md"]) {
            const r = saveNote("app", config(), "Nova", "corpo", { relacao: { nota, tipo: "substitui" } });
            assert.ok("path" in r, nota);
            assert.ok((r as SavedNote).aviso, nota);
        }
        assert.equal(readFileSync(join(raiz, "vault", "fora.md"), "utf-8"), ANTIGA);
        // O commit do vault põe o rodapé do projeto; o que importa é a decisão não ter sido marcada.
        assert.ok(ler().startsWith(ANTIGA));
    });

    it("aceita o caminho como a busca o mostra, com o projeto na frente", () => {
        for (const nota of ["app/decisoes/antiga.md", "projetos/app/decisoes/antiga.md", "decisoes/antiga.md"]) {
            assert.equal(problemaNaRelacao("app", { nota, tipo: "atualiza" }), null, nota);
        }
        assert.match(problemaNaRelacao("app", { nota: "outro/decisoes/antiga.md", tipo: "atualiza" }) ?? "", /não é uma nota/);
        assert.equal(aplicarRelacao("app", { nota: "app/decisoes/antiga.md", tipo: "atualiza" }, "decisoes/q8.md"), null);
        assert.equal(parseFrontmatter(ler()).meta.updatedBy, "q8");
    });

    it("revisar_em entra no cabeçalho; data inválida é recusada sem gravar", () => {
        const ok = saveNote("app", config(), "Com prazo", "corpo", { revisarEm: "2027-03-01" }) as SavedNote;
        assert.match(readFileSync(ok.path, "utf-8"), /\nrevisar_em: 2027-03-01\n---/);
        assert.ok("error" in saveNote("app", config(), "Ruim", "corpo", { revisarEm: "março" }));
    });

    it("revisor: relação só vale em aprovação e com valor conhecido; a decisão continua valendo", () => {
        const ids = new Set(["a", "b", "c"]);
        const { decisoes, ignoradas } = validarDecisoes([
            { id: "a", acao: "aprovar", motivo: "m", relacao: "atualiza" },
            { id: "b", acao: "descartar", motivo: "m", relacao: "substitui" },
            { id: "c", acao: "aprovar", motivo: "m", relacao: "apaga" },
        ], ids);
        assert.deepEqual(decisoes, [
            { id: "a", acao: "aprovar", motivo: "m", relacao: "atualiza" },
            { id: "b", acao: "descartar", motivo: "m" },
            { id: "c", acao: "aprovar", motivo: "m" },
        ]);
        assert.equal(ignoradas.length, 2);
    });
});
