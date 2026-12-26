import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";

import {
    lerEventosCriados, limparEventosConcluidos, registrarEventoCriado, semConcluidas,
} from "../src/vault/agenda-concluidas.js";
import { atualizarPainelSugestoes, salvarSugestoes } from "../src/vault/sugestoes.js";
import { initVault } from "../src/vault/init.js";

const AGORA = new Date("2026-12-26T12:00:00-03:00");
let raiz: string;
let vault: string;

/** Orca falso: `list` devolve os eventos dados; `delete` anota a chamada. */
function orca(eventos: { ref: string; title: string; start: string; allDay?: boolean; attendees?: unknown[] }[], ok = true): void {
    const bin = join(raiz, "orca");
    const json = JSON.stringify({ ok: true, result: { events: eventos.map((e) => ({ allDay: true, ...e })) } });
    writeFileSync(bin, `#!/usr/bin/env bash\n${ok ? "" : "exit 1\n"}`
        + `if [ "$2" = delete ]; then echo "$*" >> "${raiz}/apagados"; echo '{"ok":true}'; exit 0; fi\ncat <<'J'\n${json}\nJ\n`);
    chmodSync(bin, 0o755);
    process.env["BRAIN_ORCA_BIN"] = bin;
}
const apagados = (): string => existsSync(join(raiz, "apagados")) ? readFileSync(join(raiz, "apagados"), "utf-8") : "";
const pendencias = (texto: string): void => writeFileSync(join(vault, "pendencias.md"), `# Pendências\n\n## Pessoal\n\n${texto}\n`);

beforeEach(() => {
    raiz = mkdtempSync(join(tmpdir(), "brain-velho-"));
    vault = join(raiz, "vault");
    process.env["BRAIN_HOME"] = vault;
    initVault();
});

afterEach(() => {
    delete process.env["BRAIN_HOME"];
    delete process.env["BRAIN_ORCA_BIN"];
    rmSync(raiz, { recursive: true, force: true });
});

describe("agenda sem o que já foi concluído", () => {
    const evento = { ref: "calendar:x:event:1", titulo: "Transcrever vídeos", data: "2026-12-27" };
    const google = { ref: evento.ref, title: evento.titulo, start: evento.data };
    const feita = "- [x] Transcrever vídeos (📅 27/12/2026) ➕ 2026-12-19 ✅ 2026-12-23";

    it("apaga o evento que o brain criou, uma vez só", () => {
        registrarEventoCriado(evento); pendencias(feita); orca([google]);
        assert.equal(limparEventosConcluidos(AGORA), 1);
        assert.match(apagados(), /calendar delete calendar:x:event:1 --no-notify/);
        assert.equal(limparEventosConcluidos(AGORA), 0);
        assert.deepEqual(lerEventosCriados(), []);
    });

    it("nunca apaga: pendência aberta, evento não registrado, renomeado ou que já passou", () => {
        pendencias(feita.replace("[x]", "[ ]").replace(/ ✅.*/, "")); registrarEventoCriado(evento); orca([google]);
        assert.equal(limparEventosConcluidos(AGORA), 0);
        assert.equal(lerEventosCriados().length, 1);

        pendencias(feita); orca([{ ...google, title: "Transcrever vídeos com a Ana" }]);
        assert.equal(limparEventosConcluidos(AGORA), 0);
        assert.deepEqual(lerEventosCriados(), []);

        orca([google]);
        assert.equal(limparEventosConcluidos(AGORA), 0, "não registrado");
        registrarEventoCriado({ ...evento, data: "2026-12-20" });
        assert.equal(limparEventosConcluidos(AGORA), 0);
        assert.equal(apagados(), "");
    });

    it("nunca apaga o que mudou de hora ou ganhou convidado", () => {
        const hora = { ...google, allDay: false, start: "2026-12-27T10:00:00-03:00" };
        pendencias(feita);
        for (const mexido of [{ ...hora, start: "2026-12-27T20:00:00-03:00" }, { ...hora, attendees: [{ email: "a@b" }] }, google]) {
            registrarEventoCriado({ ...evento, hora: "10:00" }); orca([mexido]);
            assert.equal(limparEventosConcluidos(AGORA), 0);
            assert.deepEqual(lerEventosCriados(), []);
        }
        registrarEventoCriado({ ...evento, hora: "10:00" }); orca([hora]);
        assert.equal(limparEventosConcluidos(AGORA), 1);
    });

    it("não esquece o evento que a caixa registrou durante a limpeza", () => {
        registrarEventoCriado(evento); pendencias(feita); orca([google]);
        const novo = { ref: "calendar:x:event:2", titulo: "Outra", data: "2026-12-30" };
        const bin = process.env["BRAIN_ORCA_BIN"] ?? "";
        const registro = join(vault, ".brain", "eventos-criados.json");
        writeFileSync(bin, readFileSync(bin, "utf-8").replace("if [ \"$2\" = delete ]; then",
            `if [ "$2" = delete ]; then echo '${JSON.stringify([evento, novo])}' > "${registro}";`));
        assert.equal(limparEventosConcluidos(AGORA), 1);
        assert.deepEqual(lerEventosCriados(), [novo]);
    });

    it("com o Orca fechado, tenta de novo depois", () => {
        registrarEventoCriado(evento); pendencias(feita); orca([], false);
        assert.equal(limparEventosConcluidos(AGORA), 0);
        assert.equal(lerEventosCriados().length, 1);
    });

    it("esconde do painel a concluída; mantém outra data e tarefa repetida ainda aberta", () => {
        const lista = [{ titulo: "Transcrever  vídeos", data: "2026-12-27" }, { titulo: "Transcrever vídeos", data: "2026-12-28" }];
        pendencias(feita);
        assert.deepEqual(semConcluidas(lista, (e) => e).map((e) => e.data), ["2026-12-28"]);
        pendencias(`${feita}\n- [ ] Transcrever vídeos (📅 27/12/2026)`);
        assert.equal(semConcluidas(lista, (e) => e).length, 2);
    });
});

describe("sugestão velha some do painel", () => {
    const painel = (): string => /brain:sugestoes:inicio([\s\S]*?)brain:sugestoes:fim/.exec(readFileSync(join(vault, "Início.md"), "utf-8"))?.[1] ?? "";
    const aberta = "- [ ] Corrigir o listProjects ➕ 2026-12-16";

    beforeEach(() => {
        mkdirSync(join(vault, "projetos", "app"), { recursive: true });
        writeFileSync(join(vault, "projetos", "app", "projeto.md"), `---\nnome: App\nrepo: ${raiz}\nstatus: ativo\nritmo: semanal\n---\n`);
        pendencias(aberta);
        salvarSugestoes("app", [
            { texto: "Consertar a listagem", porque: "x", pendencia: "Corrigir o listProjects ➕ 2026-12-16" },
            { texto: "Medir a busca", porque: "y", pendencia: "pendência inventada" },
        ], AGORA);
    });

    it("quando a pendência fecha, dá lugar à próxima", () => {
        assert.match(painel(), /Consertar a listagem/);
        pendencias(`${aberta.replace("[ ]", "[x]")} ✅ 2026-12-26`);
        atualizarPainelSugestoes(AGORA);
        assert.doesNotMatch(painel(), /Consertar a listagem/);
        assert.match(painel(), /Medir a busca/);
    });

    it("depois de 10 dias, sai", () => {
        atualizarPainelSugestoes(new Date("2027-01-05T12:00:00-03:00"));
        assert.match(painel(), /Medir a busca|Consertar a listagem/);
        atualizarPainelSugestoes(new Date("2027-01-06T12:00:00-03:00"));
        assert.match(painel(), /Nenhuma sugestão atual/);
    });
});
