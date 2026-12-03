import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
    agruparEventosPorDia,
    caminhoNotaDiaria,
    descreverOrigem,
    deslocarMes,
    diasNoMes,
    formatarCabecalhoDia,
    formatarLinhaEvento,
    formatarTituloMes,
    gerarGradeMes,
    intervaloDoMes,
    type EventoAgenda,
} from "./agenda-modelo";

describe("agenda-modelo", () => {
    describe("gerarGradeMes", () => {
        it("alinha corretamente um mês que começa no domingo (março de 2026)", () => {
            // 2026-03-01 é domingo: na grade Seg→Dom, precisa de 6 dias de fevereiro antes
            // e termina com 5 dias de abril (total 42 células = 6 semanas).
            const grade = gerarGradeMes(2026, 3, "2026-03-15", new Set(["2026-03-01", "2026-03-15"]));

            assert.equal(grade.length, 42);
            assert.equal(grade[0]?.data, "2026-02-23");
            assert.equal(grade[0]?.noMesAtual, false);
            assert.equal(grade[5]?.data, "2026-02-28");
            assert.equal(grade[5]?.noMesAtual, false);

            // Índice 6 = coluna de Domingo da primeira semana → 1º de março.
            assert.equal(grade[6]?.data, "2026-03-01");
            assert.equal(grade[6]?.dia, 1);
            assert.equal(grade[6]?.noMesAtual, true);
            assert.equal(grade[6]?.temEvento, true);

            // 31 de março cai no índice 6 + 30 = 36 (terça-feira).
            assert.equal(grade[36]?.data, "2026-03-31");
            assert.equal(grade[36]?.noMesAtual, true);

            // Preenchimento final de abril até domingo.
            assert.equal(grade[37]?.data, "2026-04-01");
            assert.equal(grade[37]?.noMesAtual, false);
            assert.equal(grade[41]?.data, "2026-04-05");
            assert.equal(grade[41]?.noMesAtual, false);

            // Dia de hoje destacado.
            const hoje = grade.find((c) => c.data === "2026-03-15");
            assert.equal(hoje?.ehHoje, true);
            assert.equal(hoje?.temEvento, true);
        });

        it("gera fevereiro bissexto com 29 dias (fevereiro de 2024)", () => {
            // 2024-02-01 é quinta-feira (offset 3: Seg 29, Ter 30, Qua 31 de jan) + 29 dias = 32 → 35 células.
            assert.equal(diasNoMes(2024, 2), 29);
            assert.deepEqual(intervaloDoMes(2024, 2), { de: "2024-02-01", ate: "2024-02-29" });

            const grade = gerarGradeMes(2024, 2, "2024-02-29", new Set(["2024-02-29"]));
            assert.equal(grade.length, 35);
            assert.equal(grade[0]?.data, "2024-01-29");
            assert.equal(grade[3]?.data, "2024-02-01");
            assert.equal(grade[3]?.noMesAtual, true);

            // 29 de fevereiro cai no índice 3 + 28 = 31 (quinta-feira).
            assert.equal(grade[31]?.data, "2024-02-29");
            assert.equal(grade[31]?.dia, 29);
            assert.equal(grade[31]?.noMesAtual, true);
            assert.equal(grade[31]?.ehHoje, true);
            assert.equal(grade[31]?.temEvento, true);

            assert.equal(grade[32]?.data, "2024-03-01");
            assert.equal(grade[32]?.noMesAtual, false);
        });

        it("gera fevereiro não bissexto começando na segunda em exatas 4 semanas (fevereiro de 2021)", () => {
            assert.equal(diasNoMes(2021, 2), 28);
            const grade = gerarGradeMes(2021, 2, "2021-02-10");
            assert.equal(grade.length, 28);
            assert.equal(grade[0]?.data, "2021-02-01");
            assert.equal(grade[27]?.data, "2021-02-28");
            assert.ok(grade.every((c) => c.noMesAtual));
        });
    });

    describe("deslocarMes", () => {
        it("vira o ano para trás e para frente", () => {
            assert.deepEqual(deslocarMes(2026, 1, -1), { ano: 2025, mes: 12 });
            assert.deepEqual(deslocarMes(2026, 12, 1), { ano: 2027, mes: 1 });
            assert.deepEqual(deslocarMes(2026, 6, 2), { ano: 2026, mes: 8 });
        });
    });

    describe("agruparEventosPorDia e formatação", () => {
        it("ordena dia inteiro primeiro e depois por horário de início", () => {
            const eventos: EventoAgenda[] = [
                {
                    data: "2026-12-03",
                    inicio: "14:00",
                    fim: "15:00",
                    diaInteiro: false,
                    titulo: "Reunião IC",
                    local: "Lab 2",
                },
                {
                    data: "2026-12-03",
                    inicio: "08:00",
                    fim: "09:50",
                    diaInteiro: false,
                    titulo: "FGA0265 - Economia de Energia",
                    local: "FCTE - S5",
                },
                {
                    data: "2026-12-03",
                    inicio: null,
                    fim: null,
                    diaInteiro: true,
                    titulo: "Prazo de entrega",
                    local: null,
                },
            ];

            const porDia = agruparEventosPorDia(eventos);
            const lista = porDia.get("2026-12-03") ?? [];
            assert.deepEqual(
                lista.map((e) => formatarLinhaEvento(e)),
                [
                    "Dia inteiro · Prazo de entrega",
                    "08:00 · FGA0265 - Economia de Energia",
                    "14:00 · Reunião IC",
                ],
            );
        });

        it("formata título do mês, cabeçalho do dia e caminho da nota diária", () => {
            assert.equal(formatarTituloMes(2026, 12), "Dezembro 2026");
            assert.equal(formatarCabecalhoDia("2026-12-03"), "Qui, 03/12");
            assert.equal(caminhoNotaDiaria("2026-12-03"), "diario/2026-12-03.md");
        });

        it("gera selo apenas para cache ou indisponivel", () => {
            assert.equal(descreverOrigem({ origem: "orca", atualizadoEm: null, erro: null }), null);
            assert.equal(descreverOrigem({ origem: "cache", atualizadoEm: "2026-12-03T12:00:00-03:00", erro: null })?.rotulo, "Cache");
            assert.equal(descreverOrigem({ origem: "indisponivel", atualizadoEm: null, erro: "Orca fora do ar" })?.rotulo, "Indisponível");
        });
    });
});
