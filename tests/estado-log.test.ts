import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";

import { gravarCarimboEstado, readEstado, writeEstado } from "../src/vault/estado.js";
import { contextoEstado, gravarEstadoDoLog, projetosComEstadoAtrasado } from "../src/vault/estado-log.js";
import { initVault } from "../src/vault/init.js";
import { appendLog } from "../src/vault/log.js";
import { addProject } from "../src/vault/projects.js";

const NOVO = "# Estado — lab\n\n## Onde parei\n- Festa pronta.\n\n## Próximo passo\n- Testar.\n\n## Em aberto\n- (nada)\n";
const as = (hora: string) => new Date(`2026-12-24T${hora}:00`);

describe("estado.md a partir do log", () => {
    let raiz: string;
    let anterior: string | undefined;

    beforeEach(() => {
        anterior = process.env["BRAIN_HOME"];
        raiz = mkdtempSync(join(tmpdir(), "brain-estado-log-"));
        process.env["BRAIN_HOME"] = join(raiz, "vault");
        mkdirSync(join(raiz, "repo"));
        initVault();
        addProject({ slug: "lab", repo: join(raiz, "repo") });
    });
    afterEach(() => {
        if (anterior === undefined) delete process.env["BRAIN_HOME"];
        else process.env["BRAIN_HOME"] = anterior;
        rmSync(raiz, { recursive: true, force: true });
    });
    const log = (titulo: string, hora: string) =>
        appendLog("lab", { titulo, corpo: `corpo de ${titulo}`, quando: as(hora) });

    it("estado inicial com log de worker está atrasado; sem log, não", () => {
        assert.deepEqual(projetosComEstadoAtrasado(), []);
        log("worker #1", "03:51");
        assert.deepEqual(projetosComEstadoAtrasado(), ["lab"]);
        assert.deepEqual(projetosComEstadoAtrasado(0), []);
    });

    it("estado escrito à mão, sem carimbo, nunca entra na lista", () => {
        writeEstado("lab", NOVO);
        log("worker #1", "03:51");
        assert.deepEqual(projetosComEstadoAtrasado(), []);
    });

    it("carimbo mais novo que o log: em dia", () => {
        writeEstado("lab", NOVO);
        gravarCarimboEstado("lab", as("05:00"));
        log("worker #1", "03:51");
        assert.deepEqual(projetosComEstadoAtrasado(), []);
    });

    it("o contexto traz só as entradas depois do carimbo", () => {
        writeEstado("lab", NOVO);
        gravarCarimboEstado("lab", as("04:00"));
        log("antiga", "03:51");
        log("recente", "04:20");
        const contexto = contextoEstado("lab");
        assert.match(contexto, /recente/);
        assert.doesNotMatch(contexto, /antiga/);
    });

    it("gravar atualiza o estado e o projeto sai da lista", () => {
        log("worker #1", "03:51");
        contextoEstado("lab");
        assert.equal(gravarEstadoDoLog("lab", NOVO), true);
        assert.equal(readEstado("lab"), NOVO);
        assert.deepEqual(projetosComEstadoAtrasado(), []);
    });

    it("resposta sem as três seções é recusada e o arquivo fica igual", () => {
        log("worker #1", "03:51");
        contextoEstado("lab");
        const antes = readEstado("lab");
        assert.throws(() => gravarEstadoDoLog("lab", "## Onde parei\n- x\n"), /Próximo passo/);
        assert.equal(readEstado("lab"), antes);
    });

    it("entrada que chega enquanto o modelo pensa continua pendente", () => {
        log("worker #1", "03:51");
        contextoEstado("lab");
        log("worker #2", "03:53");
        gravarEstadoDoLog("lab", NOVO);
        assert.deepEqual(projetosComEstadoAtrasado(), ["lab"]);
    });

    it("estado com carimbo, mas editado à mão depois, não é tocado", () => {
        log("worker #1", "03:51");
        contextoEstado("lab");
        gravarEstadoDoLog("lab", NOVO);
        writeEstado("lab", NOVO.replace("Festa pronta", "Anotei isto à mão"));
        log("worker #2", "05:00");
        assert.deepEqual(projetosComEstadoAtrasado(), []);
    });

    it("sem edição à mão, o log seguinte volta a deixar o projeto atrasado", () => {
        log("worker #1", "03:51");
        contextoEstado("lab");
        gravarEstadoDoLog("lab", NOVO);
        log("worker #2", "05:00");
        assert.deepEqual(projetosComEstadoAtrasado(), ["lab"]);
    });

    it("se uma sessão reescreveu o estado no meio, a versão dela vence", () => {
        log("worker #1", "03:51");
        contextoEstado("lab");
        const daSessao = NOVO.replace("Festa pronta", "Sessão mais nova");
        writeEstado("lab", daSessao);
        assert.equal(gravarEstadoDoLog("lab", NOVO), false);
        assert.equal(readEstado("lab"), daSessao);
    });
});
