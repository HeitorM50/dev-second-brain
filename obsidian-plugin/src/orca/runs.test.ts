import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decisoesPendentes, escolherRun, indiceFase, interpretarRun, lerRuns, ultimosEventos, type RunEstado } from "./runs";

function run(extra: Partial<RunEstado>): RunEstado {
    return { titulo: "t", repo: "heitor-docs", status: "ativa", fase: "executar", resumo: "", atualizadaEm: "2026-12-03T10:00:00-03:00", decisoes: [], eventos: [], ...extra };
}

describe("escolherRun", () => {
    const repo = "/home/heitor/Projects/heitor-docs";
    it("pega a ativa mais recente do projeto, ignorando concluídas e de outros repos", () => {
        const runs = [
            run({ titulo: "antiga", atualizadaEm: "2026-12-01T10:00:00-03:00" }),
            run({ titulo: "nova", atualizadaEm: "2026-12-03T10:00:00-03:00" }),
            run({ titulo: "concluida", status: "concluida", atualizadaEm: "2026-12-04T10:00:00-03:00" }),
            run({ titulo: "outro", repo: "NoFluxo", atualizadaEm: "2026-12-05T10:00:00-03:00" }),
        ];
        assert.equal(escolherRun(runs, "heitor-docs", repo)?.titulo, "nova");
    });
    it("casa pelo nome da pasta do repo e por 'dono/nome', sem caixa", () => {
        assert.equal(escolherRun([run({ repo: "Heitor-Docs" })], "outro-slug", repo)?.titulo, "t");
        assert.equal(escolherRun([run({ repo: "HeitorM50/heitor-docs" })], "x", repo)?.titulo, "t");
    });
    it("devolve null sem candidata", () => {
        assert.equal(escolherRun([run({ status: "concluida" })], "heitor-docs", repo), null);
        assert.equal(escolherRun([], "heitor-docs", repo), null);
    });
});

describe("resumo da Run", () => {
    it("conta decisões em gate/proposta", () => {
        const r = run({ decisoes: [
            { id: "D1", titulo: "", status: "gate" },
            { id: "D2", titulo: "", status: "proposta" },
            { id: "D3", titulo: "", status: "aprovada" },
        ] });
        assert.equal(decisoesPendentes(r), 2);
    });
    it("3 últimos eventos, o mais novo primeiro", () => {
        const eventos = ["a", "b", "c", "d"].map((texto) => ({ em: "", tipo: "x", texto }));
        assert.deepEqual(ultimosEventos(run({ eventos })).map((e) => e.texto), ["d", "c", "b"]);
    });
    it("indiceFase", () => {
        assert.equal(indiceFase("executar"), 2);
        assert.equal(indiceFase("???"), -1);
    });
});

describe("leitura de arquivos", () => {
    it("interpretarRun rejeita o que não é Run e tolera campos faltando", () => {
        assert.equal(interpretarRun([]), null);
        assert.equal(interpretarRun({ repo: "x" }), null);
        const r = interpretarRun({ repo: "x", status: "ativa", decisoes: [{ id: "D1", status: "gate" }, 5], eventos: "lixo" });
        assert.equal(r?.decisoes.length, 1);
        assert.deepEqual(r?.eventos, []);
    });
    it("lerRuns ignora JSON quebrado e pasta inexistente", async () => {
        const dir = await mkdtemp(join(tmpdir(), "runs-"));
        await writeFile(join(dir, "a.json"), JSON.stringify({ titulo: "A", repo: "x", status: "ativa" }));
        await writeFile(join(dir, "quebrado.json"), "{ nao eh json");
        await writeFile(join(dir, "nota.txt"), "x");
        assert.deepEqual((await lerRuns(dir)).map((r) => r.titulo), ["A"]);
        assert.deepEqual(await lerRuns(join(dir, "nao-existe")), []);
    });
});
