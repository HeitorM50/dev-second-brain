// Parsers do export do Claude e do dump de memória — ver src/importar/{claude,memoria}.ts.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { it } from "node:test";

import { parseClaude } from "../src/importar/claude.js";
import { parseMemoria } from "../src/importar/memoria.js";

const fixture = JSON.parse(
    readFileSync(join(import.meta.dirname, "fixtures/importar/claude-conversations.json"), "utf-8"),
) as unknown;

it("Claude: lê a lista em ordem, aceita `text` ou blocos `content` e ignora uso de ferramenta", () => {
    const [conversa] = parseClaude(fixture).conversas;
    assert.deepEqual(conversa?.mensagens, [
        { autor: "usuario", texto: "Preciso de cache no TaskFlow. Redis ou cache em memória?" },
        { autor: "assistente", texto: "Com duas instâncias, cache em memória diverge entre elas." },
        { autor: "usuario", texto: "Faz sentido, vamos de Redis." },
    ]);
    assert.equal(conversa?.origem, "claude");
    assert.equal(conversa?.titulo, "Cache do TaskFlow");
    // o offset +00:00 e os microssegundos viram ISO normal
    assert.equal(conversa?.atualizada, "2026-11-02T14:30:00.000Z");
});

it("Claude: conversa vazia ou sem lista é pulada com o motivo", () => {
    assert.deepEqual(parseClaude(fixture).puladas, [
        { id: "claude-vazia", motivo: "nenhuma mensagem de texto" },
        { id: "claude-sem-lista", motivo: "sem `chat_messages`" },
    ]);
});

it("memória: o id vem do conteúdo — o mesmo dump com outro nome de arquivo é a mesma conversa", () => {
    const quando = new Date("2026-12-22T12:00:00Z");
    const a = parseMemoria("Heitor usa Arch.\r\nPrefere TypeScript.", "a.txt", quando).conversas[0];
    const b = parseMemoria("Heitor usa Arch.\nPrefere TypeScript.\n", "b.txt", quando).conversas[0];
    const c = parseMemoria("Outro conteúdo", "a.txt", quando).conversas[0];
    assert.equal(a?.id, b?.id);
    assert.notEqual(a?.id, c?.id);
    assert.equal(a?.mensagens.length, 1);
});

it("memória: arquivo vazio é pulado", () => {
    assert.deepEqual(parseMemoria("  \n ", "vazio.txt", new Date()).puladas, [{ id: "vazio.txt", motivo: "arquivo vazio" }]);
});
