import assert from "node:assert/strict";
import test from "node:test";
import { avisoCache, resumoRoadmap, rotuloDia, type RoadmapAberto } from "./foco-modelo";

const roadmap: RoadmapAberto = {
    slug: "heitor-docs",
    nome: "IC",
    arquivo: "projetos/heitor-docs/roadmaps/semana-2026-12-07.md",
    feitas: 2,
    total: 6,
    faltam: [],
    proximaReuniao: "2026-12-15",
};

test("resumoRoadmap mostra progresso e reunião", () => {
    assert.equal(resumoRoadmap(roadmap), "IC · 2 de 6 · reunião ter 15/12");
});

test("resumoRoadmap sem reunião omite a parte da reunião", () => {
    assert.equal(resumoRoadmap({ ...roadmap, proximaReuniao: null }), "IC · 2 de 6");
});

test("rotuloDia: hoje, amanhã e outro dia", () => {
    assert.equal(rotuloDia("2026-12-17", "2026-12-17"), "hoje");
    assert.equal(rotuloDia("2026-12-18", "2026-12-17"), "amanhã");
    assert.equal(rotuloDia("2026-12-21", "2026-12-17"), "seg 21/12");
});

test("rotuloDia: virada de ano ainda é amanhã", () => {
    assert.equal(rotuloDia("2027-01-01", "2026-12-31"), "amanhã");
});

test("avisoCache mostra a data e a hora da agenda guardada", () => {
    assert.equal(avisoCache("2026-12-17T10:05:00-03:00", "sem rede"), "Agenda guardada de qui 17/12 10:05 (sem rede)");
});
