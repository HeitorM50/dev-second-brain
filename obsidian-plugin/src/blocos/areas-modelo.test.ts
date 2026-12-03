import assert from "node:assert/strict";
import test from "node:test";
import { interpretarAreas } from "./areas-modelo";

test("interpreta cards e preserva o markdown de cada área", () => {
    const cards = interpretarAreas(
        "Faculdade | graduation-cap\n[[projetos/heitor-docs/estado|IC]] · [Moodle](https://moodle.example)\n\nProjetos | folder-kanban\n[[Início]]",
    );

    assert.deepEqual(cards, [
        {
            titulo: "Faculdade",
            icone: "graduation-cap",
            markdown: "[[projetos/heitor-docs/estado|IC]] · [Moodle](https://moodle.example)",
        },
        { titulo: "Projetos", icone: "folder-kanban", markdown: "[[Início]]" },
    ]);
});

test("ignora linhas sem cabeçalho válido e conteúdo sem card", () => {
    assert.deepEqual(interpretarAreas("texto solto\n\n | sem título\n\nPessoal | user-round\n[[Diário]]"), [
        { titulo: "Pessoal", icone: "user-round", markdown: "[[Diário]]" },
    ]);
});
