import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { comoCallout } from "../src/vault/painel.js";

describe("comoCallout", () => {
    it("transforma título e corpo em callout, com linha vazia como '>'", () => {
        const md = "## Hoje\n\n### Agenda\n- 10:00 aula\n\n### Pendências\nNenhuma.";
        assert.equal(
            comoCallout("hoje", md),
            "> [!todo] Hoje\n> ### Agenda\n> - 10:00 aula\n>\n> ### Pendências\n> Nenhuma.",
        );
    });

    it("seção recolhida ganha o sufixo '-'", () => {
        assert.equal(comoCallout("saude", "## Saúde\n\n- caixa: ok"), "> [!info]- Saúde\n> - caixa: ok");
    });

    it("id fora do mapa ou sem título '## ' fica intacto", () => {
        assert.equal(comoCallout("pendencias", "- comprar café"), "- comprar café");
        assert.equal(comoCallout("hoje", "sem título"), "sem título");
    });
});
