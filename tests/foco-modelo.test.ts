import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
    ehMeta,
    escolherMeta,
    extrairChecklist,
    lerRoadmapAberto,
    type EventoFoco,
} from "../src/vault/foco.js";

function evento(data: string, titulo: string): EventoFoco {
    return { data, inicio: null, fim: null, diaInteiro: true, titulo, ref: null, checklist: [], links: [] };
}

describe("extrairChecklist", () => {
    it("reconhece ☐/☑/✅ e - [ ]/- [x] e ignora texto solto", () => {
        const { checklist } = extrairChecklist("☐ A\n☑ B\n✅ C\n- [ ] D\n- [x] E\ntexto solto");
        assert.deepEqual(checklist.map((i) => i.texto), ["A", "B", "C", "D", "E"]);
        assert.deepEqual(checklist.map((i) => i.feito), [false, true, true, false, true]);
    });

    it("tira pontuação do fim dos links e remove duplicatas", () => {
        const { links } = extrairChecklist("🔗 https://x.dev/a.\nver (https://y.dev/b)\nde novo https://x.dev/a");
        assert.deepEqual(links, ["https://x.dev/a", "https://y.dev/b"]);
    });

    it("entende a descrição em HTML do Google Calendar", () => {
        const { checklist, links } = extrairChecklist('☐ A<br>☐ B<br><a href="https://z.dev">z</a>');
        assert.deepEqual(checklist.map((i) => i.texto), ["A", "B"]);
        assert.deepEqual(links, ["https://z.dev"]);
    });
});

describe("escolherMeta", () => {
    it("identifica a Meta pelo prefixo", () => {
        assert.equal(ehMeta("📌 Meta S6 · MCP"), true);
        assert.equal(ehMeta("🎯 AI Eng · Bloco"), false);
    });

    it("pega a Meta mais recente até hoje", () => {
        const metas = [evento("2026-12-08", "📌 Meta S5"), evento("2026-12-15", "📌 Meta S6")];
        assert.equal(escolherMeta(metas, "2026-12-17")?.titulo, "📌 Meta S6");
    });

    it("sem Meta passada, pega a próxima; sem nenhuma, null", () => {
        assert.equal(escolherMeta([evento("2026-12-21", "📌 Meta S7")], "2026-12-17")?.titulo, "📌 Meta S7");
        assert.equal(escolherMeta([evento("2026-12-17", "Aula")], "2026-12-17"), null);
    });
});

describe("lerRoadmapAberto", () => {
    it("conta feitas e lista as que faltam", () => {
        const md = "# R\n- [x] a\n- [x] b\n- [ ] c\n- [ ] d\n- [ ] e\n";
        assert.deepEqual(lerRoadmapAberto(md), { feitas: 2, total: 5, faltam: ["c", "d", "e"] });
    });

    it("roadmap sem checkbox dá zero", () => {
        assert.deepEqual(lerRoadmapAberto("# R\ntexto"), { feitas: 0, total: 0, faltam: [] });
    });
});
