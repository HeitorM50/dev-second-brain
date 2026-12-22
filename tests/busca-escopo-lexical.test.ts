// Máscara de escopo com o BM25 LIGADO. Arquivo separado porque LEXICAL_WEIGHT é lido
// quando o módulo carrega (padrão 0 em produção — ver store.ts) e o node:test roda
// cada arquivo num processo próprio.
//
// O que protege: com o BM25 na fusão, um trecho barrado (wiki, ou fora da janela de
// datas) continua no ranking lexical. Se o resultado fosse cortado em k ANTES de
// descartar os barrados, viriam menos de k trechos.
import assert from "node:assert/strict";
import { it } from "node:test";

process.env["LEXICAL_WEIGHT"] = "1";
// Import dinâmico: o estático seria içado para antes da linha acima.
const { buildLexicalIndex } = await import("../src/lexical.js");
const { buildNoteIndex, extractLinks } = await import("../src/links.js");
const { hybridSearch } = await import("../src/store.js");
type IndexedChunk = import("../src/store.js").IndexedChunk;

it("com BM25 ligado, trecho de wiki não consome vaga do top-k", () => {
    const chunk = (source: string, embedding: number[], text: string, wiki = false): IndexedChunk => ({
        vault: "alfa",
        source,
        meta: wiki ? { kind: "wiki" } : {},
        text: `Fonte: ${source}\n${text}`,
        hash: source,
        embedding,
    });
    // O wiki domina o BM25 (repete os termos da pergunta).
    const chunks = [
        chunk("wiki/banco.md", [1, 0], "postgres banco postgres banco postgres banco", true),
        chunk("decisoes/a.md", [0.9, 0.1], "postgres"),
        chunk("decisoes/b.md", [0.6, 0.4], "outra coisa"),
        chunk("decisoes/c.md", [0.5, 0.5], "mais outra"),
    ];
    const searchable = {
        chunks,
        lexical: buildLexicalIndex(chunks.map((c) => c.text)),
        links: chunks.map((c) => extractLinks(c.text)),
        noteIndex: buildNoteIndex(chunks.map((c) => c.source)),
    };

    const hits = hybridSearch("postgres banco", [1, 0], searchable, 2);
    assert.equal(hits.length, 2);
    assert.ok(hits.every((h) => !h.source.startsWith("wiki/")));
});
