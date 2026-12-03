import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
    agruparPendencias,
    analisarPrazo,
    extrairNomesCategorias,
    formatarCabecalhoCategoria,
    formatarIdade,
    hojeIso,
    montarArgsAdicionar,
    type CategoriaPendencias,
    type ItemPendencia,
} from "./todo-modelo";

function itemExemplo(parcial: Partial<ItemPendencia> = {}): ItemPendencia {
    return {
        id: "9f2c1a0b7d3e4f51",
        texto: "Escrever artigo para o Arandu",
        feito: false,
        prazo: null,
        hora: null,
        criadaEm: "2026-12-03",
        ...parcial,
    };
}

describe("todo-modelo", () => {
    describe("formatarIdade", () => {
        it("retorna 'hoje' quando criada no mesmo dia", () => {
            assert.equal(formatarIdade("2026-12-03", "2026-12-03"), "hoje");
        });

        it("retorna '1 d' e '3 d' para dias anteriores", () => {
            assert.equal(formatarIdade("2026-12-02", "2026-12-03"), "1 d");
            assert.equal(formatarIdade("2026-11-30", "2026-12-03"), "3 d");
        });

        it("trata data futura como 'hoje' e nula/inválida como null", () => {
            assert.equal(formatarIdade("2026-12-05", "2026-12-03"), "hoje");
            assert.equal(formatarIdade(null, "2026-12-03"), null);
            assert.equal(formatarIdade("2026-02-30", "2026-12-03"), null);
        });
    });

    describe("analisarPrazo", () => {
        it("identifica prazo futuro com e sem hora", () => {
            assert.deepEqual(analisarPrazo("2026-12-05", null, "2026-12-03"), {
                rotulo: "📅 05/12",
                vencido: false,
                venceHoje: false,
            });
            assert.deepEqual(analisarPrazo("2026-12-05", "14:00", "2026-12-03"), {
                rotulo: "📅 05/12 14:00",
                vencido: false,
                venceHoje: false,
            });
        });

        it("marca prazo vencido quando anterior a hoje", () => {
            assert.deepEqual(analisarPrazo("2026-12-01", null, "2026-12-03"), {
                rotulo: "📅 01/12",
                vencido: true,
                venceHoje: false,
            });
        });

        it("marca venceHoje quando igual a hoje (não vencido)", () => {
            assert.deepEqual(analisarPrazo("2026-12-03", "18:30", "2026-12-03"), {
                rotulo: "📅 03/12 18:30",
                vencido: false,
                venceHoje: true,
            });
        });

        it("retorna null quando prazo é nulo ou inválido", () => {
            assert.equal(analisarPrazo(null, "10:00", "2026-12-03"), null);
            assert.equal(analisarPrazo("invalido", null, "2026-12-03"), null);
        });
    });

    describe("agruparPendencias", () => {
        it("preserva ordem, conta itens e oculta categorias vazias por padrão", () => {
            const entrada: CategoriaPendencias[] = [
                { nome: "Pessoal", itens: [itemExemplo({ id: "1" }), itemExemplo({ id: "2" })] },
                { nome: "Vazia", itens: [] },
                { nome: "Faculdade", itens: [itemExemplo({ id: "3" })] },
            ];
            const grupos = agruparPendencias(entrada);
            assert.equal(grupos.length, 2);
            assert.equal(grupos[0]?.nome, "Pessoal");
            assert.equal(grupos[0]?.total, 2);
            assert.equal(formatarCabecalhoCategoria(grupos[0]!.nome, grupos[0]!.total), "Pessoal · 2");
            assert.equal(grupos[1]?.nome, "Faculdade");
            assert.equal(grupos[1]?.total, 1);
        });

        it("mescla categorias com o mesmo nome na primeira ocorrência", () => {
            const entrada: CategoriaPendencias[] = [
                { nome: "Pessoal", itens: [itemExemplo({ id: "1" })] },
                { nome: "Trabalho", itens: [itemExemplo({ id: "2" })] },
                { nome: "Pessoal", itens: [itemExemplo({ id: "3" })] },
            ];
            const grupos = agruparPendencias(entrada);
            assert.deepEqual(
                grupos.map((g) => [g.nome, g.total]),
                [
                    ["Pessoal", 2],
                    ["Trabalho", 1],
                ],
            );
        });
    });

    describe("extrairNomesCategorias e montarArgsAdicionar", () => {
        it("garante 'Pessoal' quando não há categorias", () => {
            assert.deepEqual(extrairNomesCategorias([]), ["Pessoal"]);
        });

        it("remove duplicatas preservando a ordem", () => {
            const entrada: CategoriaPendencias[] = [
                { nome: "Faculdade", itens: [] },
                { nome: "Pessoal", itens: [] },
                { nome: "Faculdade", itens: [] },
            ];
            assert.deepEqual(extrairNomesCategorias(entrada), ["Faculdade", "Pessoal"]);
        });

        it("monta argumentos do CLI conforme o contrato", () => {
            assert.deepEqual(
                montarArgsAdicionar({
                    categoria: "  ",
                    texto: "  Revisar PR  ",
                    prazo: "2026-12-05",
                    hora: "14:00",
                }),
                [
                    "pendencias",
                    "adicionar",
                    "--categoria",
                    "Pessoal",
                    "--texto",
                    "Revisar PR",
                    "--prazo",
                    "2026-12-05",
                    "--hora",
                    "14:00",
                    "--json",
                ],
            );
        });

        it("formata hojeIso usando data local", () => {
            assert.equal(hojeIso(new Date(2026, 11, 3, 23, 50, 0)), "2026-12-03");
        });
    });
});
