import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { garantirLinksDeProjeto } from "../src/vault/links-projeto.js";

describe("links de projeto no vault", () => {
    let home: string;
    let dir: string;
    const antigoHome = process.env["BRAIN_HOME"];

    function escrever(relativo: string, texto: string): string {
        const caminho = join(dir, relativo);
        mkdirSync(join(caminho, ".."), { recursive: true });
        writeFileSync(caminho, texto, "utf-8");
        return caminho;
    }

    beforeEach(() => {
        home = mkdtempSync(join(tmpdir(), "brain-links-"));
        process.env["BRAIN_HOME"] = home;
        dir = join(home, "projetos", "alfa");
        escrever("projeto.md", "---\nnome: Projeto Alfa\nstatus: ativo\n---\n\n# Alfa\n");
    });

    afterEach(() => {
        rmSync(home, { recursive: true, force: true });
        if (antigoHome === undefined) {
            delete process.env["BRAIN_HOME"];
        } else {
            process.env["BRAIN_HOME"] = antigoHome;
        }
    });

    it("liga notas ao hub, o hub ao estado, e não toca estado nem link escrito à mão", () => {
        const estadoTexto = "# Estado\n\n## Onde parei\n- x\n";
        const estado = escrever("estado.md", estadoTexto);
        const decisao = escrever("decisoes/usar-x.md", "# Decisão: usar X\n");
        const log = escrever("log/2026-12-15.md", "## 10:00 · Sessão\nfeito"); // sem \n final
        const manual = "Ver [[projetos/alfa/projeto]].\n";
        const comLink = escrever("roadmaps/semana.md", manual);

        assert.equal(garantirLinksDeProjeto(), 3); // hub + decisão + log

        const rodape = "Projeto: [[projetos/alfa/projeto|Projeto Alfa]]";
        assert.equal(readFileSync(decisao, "utf-8"), `# Decisão: usar X\n\n---\n${rodape}\n`);
        // Linha em branco antes do `---`: sem ela o Markdown viraria "feito" num título.
        assert.equal(readFileSync(log, "utf-8"), `## 10:00 · Sessão\nfeito\n\n---\n${rodape}\n`);
        assert.equal(readFileSync(estado, "utf-8"), estadoTexto);
        assert.equal(readFileSync(comLink, "utf-8"), manual);
        assert.match(readFileSync(join(dir, "projeto.md"), "utf-8"), /Estado atual: \[\[projetos\/alfa\/estado\]\]\n$/);
    });

    it("é idempotente: a segunda rodada não altera nada", () => {
        escrever("estado.md", "# Estado\n");
        escrever("decisoes/a.md", "# A\n");
        garantirLinksDeProjeto();
        assert.equal(garantirLinksDeProjeto(), 0);
    });

    it("sem a pasta projetos/ não faz nada", () => {
        rmSync(join(home, "projetos"), { recursive: true });
        assert.equal(garantirLinksDeProjeto(), 0);
    });
});
