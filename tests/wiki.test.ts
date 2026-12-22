// Camada de wiki (síntese gerada a partir das notas) — ver src/vault/wiki.ts.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it, test } from "node:test";

import { isWikiPage, parseFrontmatter } from "../src/frontmatter.js";
import { buildLexicalIndex } from "../src/lexical.js";
import { buildNoteIndex, extractLinks } from "../src/links.js";
import {
    hybridSearch,
    lexicalSearch,
    relatedWikiPage,
    type IndexedChunk,
    type Searchable,
} from "../src/store.js";
import { buildWikiContext, qualifyLinks, validateWikiPages, writeWiki } from "../src/vault/wiki.js";

test("frontmatter: `tipo: wiki` marca a nota como página de síntese", () => {
    const { meta } = parseFrontmatter("---\ntipo: wiki\ndata: 2026-12-21\n---\n# Busca\n");
    assert.equal(meta.kind, "wiki");
    assert.equal(isWikiPage(meta), true);
});

test("frontmatter: `type` em inglês é aceito como sinônimo", () => {
    const { meta } = parseFrontmatter("---\ntype: wiki\n---\ncorpo");
    assert.equal(isWikiPage(meta), true);
});

test("frontmatter: nota comum (sem tipo) não é wiki", () => {
    const { meta } = parseFrontmatter("---\ndata: 2026-12-21\nstatus: ativo\n---\ncorpo");
    assert.equal(meta.kind, undefined);
    assert.equal(isWikiPage(meta), false);
});

describe("wiki: contexto para o LLM", () => {
    let home: string;
    let dir: string;
    const antigoHome = process.env["BRAIN_HOME"];

    function escrever(relativo: string, texto: string): void {
        const caminho = join(dir, relativo);
        mkdirSync(join(caminho, ".."), { recursive: true });
        writeFileSync(caminho, texto, "utf-8");
    }

    beforeEach(() => {
        home = mkdtempSync(join(tmpdir(), "brain-wiki-"));
        process.env["BRAIN_HOME"] = home;
        dir = join(home, "projetos", "alfa");
        escrever("projeto.md", "---\nnome: Alfa\n---\n# Alfa\n");
        escrever(
            "decisoes/usar-postgres.md",
            "---\ndata: 2026-12-01\nstatus: ativo\n---\n# Decisão: usar Postgres\n\nPorque sim."
                + "\n\n---\nProjeto: [[projetos/alfa/projeto|Alfa]]\n",
        );
        escrever("aprendizados/cache-frio.md", "# Cache frio é lento\n");
        escrever("log/2026-12-01.md", "## sessão\nnão deve entrar\n");
        escrever("wiki/banco.md", "---\ntipo: wiki\n---\n# Banco\nnão deve entrar\n");
    });

    afterEach(() => {
        rmSync(home, { recursive: true, force: true });
        if (antigoHome === undefined) {
            delete process.env["BRAIN_HOME"];
        } else {
            process.env["BRAIN_HOME"] = antigoHome;
        }
    });

    it("lê só decisoes/ e aprendizados/, limpo de frontmatter e rodapé", () => {
        const ctx = buildWikiContext("alfa");

        assert.deepEqual(ctx.notas.map((n) => [n.key, n.tipo]), [
            ["usar-postgres", "decisao"],
            ["cache-frio", "aprendizado"],
        ]);
        const [postgres] = ctx.notas;
        assert.equal(postgres?.titulo, "Decisão: usar Postgres");
        assert.equal(postgres?.data, "2026-12-01");
        assert.equal(postgres?.status, "ativo");
        assert.equal(postgres?.corpo, "# Decisão: usar Postgres\n\nPorque sim.");
        // wiki/ fica fora da entrada, mas o tema existente é informado
        assert.deepEqual(ctx.temasExistentes, ["banco"]);
    });

    it("hash é estável sem mudança e muda quando uma nota muda (até só o status)", () => {
        const antes = buildWikiContext("alfa").hashFontes;
        assert.equal(buildWikiContext("alfa").hashFontes, antes);

        // log e wiki não são fonte: mexer neles não invalida o wiki
        escrever("log/2026-12-02.md", "outra sessão\n");
        assert.equal(buildWikiContext("alfa").hashFontes, antes);

        escrever(
            "decisoes/usar-postgres.md",
            // idêntico ao original, exceto o status
            "---\ndata: 2026-12-01\nstatus: superseded\n---\n# Decisão: usar Postgres\n\nPorque sim."
                + "\n\n---\nProjeto: [[projetos/alfa/projeto|Alfa]]\n",
        );
        assert.notEqual(buildWikiContext("alfa").hashFontes, antes);
    });

    it("emDia compara com o hash gravado no wiki/index.md", () => {
        const { hashFontes } = buildWikiContext("alfa");
        assert.equal(buildWikiContext("alfa").emDia, false);

        escrever("wiki/index.md", `---\ntipo: wiki\nhash_fontes: ${hashFontes}\n---\n# Wiki\n`);
        const ctx = buildWikiContext("alfa");
        assert.equal(ctx.hashAnterior, hashFontes);
        assert.equal(ctx.emDia, true);
        assert.deepEqual(ctx.temasExistentes, ["banco"]); // index.md não é tema
    });
});

describe("wiki: validação e gravação", () => {
    let home: string;
    let dir: string;
    const antigoHome = process.env["BRAIN_HOME"];

    function escrever(relativo: string, texto: string): void {
        const caminho = join(dir, relativo);
        mkdirSync(join(caminho, ".."), { recursive: true });
        writeFileSync(caminho, texto, "utf-8");
    }
    const pagina = (tema: string, corpo: string) => ({ tema, titulo: `T ${tema}`, corpo, fontes: [] });

    beforeEach(() => {
        home = mkdtempSync(join(tmpdir(), "brain-wiki-g-"));
        process.env["BRAIN_HOME"] = home;
        dir = join(home, "projetos", "alfa");
        escrever("projeto.md", "---\nnome: Alfa\n---\n# Alfa\n");
        escrever("decisoes/usar-postgres.md", "# Decisão: usar Postgres\n");
        escrever("aprendizados/cache-frio.md", "# Cache frio é lento\n");
    });

    afterEach(() => {
        rmSync(home, { recursive: true, force: true });
        if (antigoHome === undefined) {
            delete process.env["BRAIN_HOME"];
        } else {
            process.env["BRAIN_HOME"] = antigoHome;
        }
    });

    it("rejeita link inventado, slug ruim, H1, tema repetido e corpo sem citação", () => {
        const keys = new Set(["usar-postgres", "cache-frio"]);
        const { validas, rejeitadas } = validateWikiPages([
            pagina("banco", "Usa Postgres. [[usar-postgres]]"),
            pagina("inventa", "Usa pgvector. [[usar-pgvector]]"),
            pagina("Banco Novo", "x [[usar-postgres]]"),
            pagina("titulo", "# Título\nx [[usar-postgres]]"),
            pagina("banco", "de novo [[cache-frio]]"),
            pagina("sem-fonte", "Afirmação solta."),
        ], keys);

        assert.deepEqual(validas.map((p) => [p.tema, p.fontes]), [["banco", ["usar-postgres"]]]);
        const motivos = Object.fromEntries(rejeitadas.map((r) => [r.tema, r.motivos.join(" | ")]));
        assert.match(motivos["inventa"] ?? "", /\[\[usar-pgvector\]\]/);
        assert.match(motivos["Banco Novo"] ?? "", /slug/);
        assert.match(motivos["titulo"] ?? "", /H1/);
        assert.match(motivos["banco"] ?? "", /repetido/);
        assert.match(motivos["sem-fonte"] ?? "", /nenhuma citação/);
    });

    it("qualifica links com o caminho do projeto e preserva links já completos", () => {
        const paths = new Map([["usar-postgres", "decisoes/usar-postgres"]]);
        assert.equal(
            qualifyLinks("a [[usar-postgres]] b [[x/y]] c [[usar-postgres|PG]]", "alfa", paths),
            "a [[projetos/alfa/decisoes/usar-postgres|usar-postgres]] b [[x/y]] c [[usar-postgres|PG]]",
        );
    });

    it("compilação completa grava, apaga tema sumido e carimba o hash", () => {
        escrever("wiki/velho.md", "---\ntipo: wiki\n---\n# Velho\n");
        const r = writeWiki("alfa", [
            pagina("banco", "Postgres. [[usar-postgres]]"),
            pagina("desempenho", "Cache. [[cache-frio]]"),
        ], "2026-12-21");

        assert.equal(r.completa, true);
        assert.deepEqual(r.removidas, ["velho"]);
        assert.equal(existsSync(join(dir, "wiki/velho.md")), false);

        const banco = readFileSync(join(dir, "wiki/banco.md"), "utf-8");
        assert.match(banco, /^---\ntipo: wiki\n/);
        assert.match(banco, /fontes: \[usar-postgres\]/);
        assert.match(banco, /\[\[projetos\/alfa\/decisoes\/usar-postgres\|usar-postgres\]\]/);

        const ctx = buildWikiContext("alfa");
        assert.equal(ctx.emDia, true);
        assert.deepEqual(ctx.temasExistentes, ["banco", "desempenho"]);
    });

    it("compilação parcial grava as válidas, mas não apaga nem carimba o hash", () => {
        escrever("wiki/velho.md", "---\ntipo: wiki\n---\n# Velho\n");
        const r = writeWiki("alfa", [
            pagina("banco", "Postgres. [[usar-postgres]]"),
            pagina("ruim", "Inventa. [[nao-existe]]"),
        ], "2026-12-21");

        assert.equal(r.completa, false);
        assert.deepEqual(r.gravadas, ["banco"]);
        assert.equal(existsSync(join(dir, "wiki/velho.md")), true);
        assert.equal(buildWikiContext("alfa").emDia, false);
        assert.match(readFileSync(join(dir, "wiki/index.md"), "utf-8"), /\[\[projetos\/alfa\/wiki\/velho\|Velho\]\]/);
    });

    it("nada válido → wiki intocado", () => {
        const r = writeWiki("alfa", [pagina("ruim", "x [[nao-existe]]")], "2026-12-21");
        assert.deepEqual(r.gravadas, []);
        assert.equal(existsSync(join(dir, "wiki")), false);
    });
});

describe("wiki: canal separado na busca", () => {
    // Vetores 2D feitos à mão: a pergunta aponta para [1, 0].
    const chunk = (source: string, embedding: number[], text: string, wiki = false): IndexedChunk => ({
        vault: "alfa",
        source,
        meta: wiki ? { kind: "wiki" } : {},
        text: `Fonte: ${source}\n${text}`,
        hash: source,
        embedding,
    });
    const montar = (chunks: IndexedChunk[]): Searchable => ({
        chunks,
        lexical: buildLexicalIndex(chunks.map((c) => c.text)),
        links: chunks.map((c) => extractLinks(c.text)),
        noteIndex: buildNoteIndex(chunks.map((c) => c.source)),
    });
    const pergunta = [1, 0];

    it("o wiki nunca ocupa vaga no top-k, mesmo sendo o mais parecido", () => {
        const s = montar([
            chunk("wiki/banco.md", [1, 0], "postgres banco postgres banco", true),
            chunk("decisoes/a.md", [0.9, 0.1], "postgres"),
            chunk("decisoes/b.md", [0.5, 0.5], "banco"),
        ]);
        const hits = hybridSearch("postgres banco", pergunta, s, 2);
        // o wiki fica de fora mesmo sendo o mais parecido. (O corte em k com BM25
        // ligado é coberto em busca-escopo-lexical.test.ts.)
        assert.deepEqual(hits.map((h) => h.source), ["decisoes/a.md", "decisoes/b.md"]);
    });

    it("scope wiki busca só nas páginas de síntese", () => {
        const s = montar([
            chunk("decisoes/a.md", [1, 0], "postgres"),
            chunk("wiki/banco.md", [0.8, 0.6], "postgres", true),
        ]);
        assert.deepEqual(hybridSearch("postgres", pergunta, s, 5, { scope: "wiki" }).map((h) => h.source), ["wiki/banco.md"]);
    });

    it("relatedWikiPage só anexa a página acima do limiar de semelhança", () => {
        const perto = montar([chunk("wiki/banco.md", [0.8, 0.6], "x", true)]); // cosseno 0,8
        const longe = montar([chunk("wiki/banco.md", [0.3, 0.95], "x", true)]); // cosseno ~0,30
        assert.equal(relatedWikiPage("x", pergunta, perto)?.source, "wiki/banco.md");
        assert.equal(relatedWikiPage("x", pergunta, longe), null);
    });

    it("plano B por palavra-chave também ignora o wiki", () => {
        const s = montar([
            chunk("wiki/banco.md", [0, 1], "postgres postgres postgres", true),
            chunk("decisoes/a.md", [0, 1], "postgres"),
        ]);
        assert.deepEqual(lexicalSearch(s, "postgres", 5).map((h) => h.source), ["decisoes/a.md"]);
    });
});
