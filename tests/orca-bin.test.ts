import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { orcaBin } from "../src/vault/caixa.js";

describe("orcaBin", () => {
    let dir: string;
    const criar = (nome: string) => {
        const p = join(dir, nome);
        writeFileSync(p, "#!/bin/sh\n");
        chmodSync(p, 0o755);
        return p;
    };

    before(() => {
        dir = mkdtempSync(join(tmpdir(), "orca-bin-"));
    });
    after(() => rmSync(dir, { recursive: true, force: true }));

    it("BRAIN_ORCA_BIN tem prioridade sobre tudo", () => {
        assert.equal(orcaBin({ BRAIN_ORCA_BIN: "/x/orca", ORCA_CLI_COMMAND: "orca-dev", PATH: dir }), "/x/orca");
    });

    it("usa ORCA_CLI_COMMAND quando não há override", () => {
        assert.equal(orcaBin({ ORCA_CLI_COMMAND: "orca-dev", PATH: dir }), "orca-dev");
    });

    it("sem nada no PATH cai no nome 'orca'", () => {
        assert.equal(orcaBin({ PATH: dir }), "orca");
    });

    it("acha 'orca' no PATH, mas prefere 'orca-ide' quando os dois existem", () => {
        const orca = criar("orca");
        assert.equal(orcaBin({ PATH: dir }), orca);
        const ide = criar("orca-ide");
        assert.equal(orcaBin({ PATH: `/nao/existe:${dir}` }), ide);
    });
});
