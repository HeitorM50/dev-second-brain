// Parser do export do ChatGPT — ver src/importar/chatgpt.ts.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { it } from "node:test";

import { parseChatGpt } from "../src/importar/chatgpt.js";

const fixture = JSON.parse(
    readFileSync(join(import.meta.dirname, "fixtures/importar/chatgpt-conversations.json"), "utf-8"),
) as unknown;

it("segue só o fio principal da árvore: o galho regenerado e o sistema ficam de fora", () => {
    const { conversas } = parseChatGpt(fixture);
    const [conversa] = conversas;

    assert.deepEqual(conversa?.mensagens, [
        // a imagem saiu, o texto da mesma mensagem ficou
        { autor: "usuario", texto: "Postgres ou MongoDB para o TaskFlow?" },
        { autor: "assistente", texto: "Postgres: os dados são relacionais." },
        { autor: "usuario", texto: "Fechado, vamos de Postgres." },
    ]);
    assert.ok(!JSON.stringify(conversa).includes("DESCARTADA"));
});

it("converte as datas de segundos (epoch) para ISO e guarda id e título", () => {
    const [conversa] = parseChatGpt(fixture).conversas;
    assert.equal(conversa?.origem, "chatgpt");
    assert.equal(conversa?.id, "conv-arvore");
    assert.equal(conversa?.titulo, "Banco para o TaskFlow");
    assert.equal(conversa?.criada, "2025-12-06T05:46:40.500Z");
    assert.equal(conversa?.atualizada, "2025-12-06T06:46:40.000Z");
});

it("conversa malformada é pulada com o motivo, sem derrubar as outras", () => {
    const { conversas, puladas } = parseChatGpt(fixture);
    assert.equal(conversas.length, 1);
    assert.deepEqual(puladas, [{ id: "conv-quebrada", motivo: "sem `mapping`" }]);
});

it("sem current_node, usa a folha mais recente", () => {
    const semCurrent = structuredClone(fixture) as Record<string, unknown>[];
    delete semCurrent[0]?.["current_node"];
    const [conversa] = parseChatGpt(semCurrent).conversas;
    // n5 (create_time 1765000040) é a folha mais nova; n3 (descartada) é mais velha
    assert.equal(conversa?.mensagens.at(-1)?.texto, "Fechado, vamos de Postgres.");
});

it("arquivo que não é lista não quebra: vira uma pulada", () => {
    assert.deepEqual(parseChatGpt({ erro: true }).puladas, [
        { id: "(arquivo)", motivo: "o export não é uma lista de conversas" },
    ]);
});
