import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import type { Foco } from "../src/vault/foco.js";

const REPO_ROOT = resolve(import.meta.dirname, "..");
const BIN_BRAIN = join(REPO_ROOT, "bin", "brain");

type FakeCfg = {
    events: Array<Record<string, unknown>>;
    descricoes: Record<string, string>;
    listExit: number;
    getFalha: string[];
};

// Orca falso: lê a config a cada chamada (o teste pode mudá-la entre execuções)
// e registra cada chamada num .jsonl para contar list/get.
function criarOrcaFalso(dir: string): { bin: string; log: string; cfg: string } {
    const bin = join(dir, "orca-falso.mjs");
    const log = join(dir, "orca-chamadas.jsonl");
    const cfg = join(dir, "orca-config.json");
    writeFileSync(
        bin,
        `#!/usr/bin/env node
import { appendFileSync, readFileSync } from "node:fs";
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + "\\n");
const cfg = JSON.parse(readFileSync(${JSON.stringify(cfg)}, "utf-8"));
if (args[0] === "calendar" && args[1] === "list") {
    if (cfg.listExit !== 0) { process.stderr.write("orca fora do ar\\n"); process.exit(cfg.listExit); }
    process.stdout.write(JSON.stringify({ ok: true, result: { events: cfg.events } }) + "\\n");
    process.exit(0);
}
if (args[0] === "calendar" && args[1] === "get") {
    const ref = args[args.indexOf("--ref") + 1];
    if (cfg.getFalha.includes(ref)) { process.stderr.write("falhou\\n"); process.exit(1); }
    process.stdout.write(JSON.stringify({ ok: true, result: { event: { ref, description: cfg.descricoes[ref] ?? "" } } }) + "\\n");
    process.exit(0);
}
process.exit(2);
`,
        "utf-8",
    );
    chmodSync(bin, 0o755);
    return { bin, log, cfg };
}

const EVENTOS = [
    { ref: "m1", title: "📌 Meta S6 · MCP", start: "2026-12-15", end: "2026-12-16", allDay: true },
    { ref: "a1", title: "Bloco A", start: "2026-12-17T09:00:00-03:00", end: "2026-12-17T12:00:00-03:00", allDay: false },
    { ref: "b1", title: "Bloco B", start: "2026-12-17T14:00:00-03:00", end: "2026-12-17T16:00:00-03:00", allDay: false },
    { ref: "c1", title: "Amanhã", start: "2026-12-18T09:00:00-03:00", end: "2026-12-18T12:00:00-03:00", allDay: false },
    { ref: "d1", title: "Longe demais", start: "2026-12-25T09:00:00-03:00", end: "2026-12-25T10:00:00-03:00", allDay: false },
];

describe("CLI brain foco", () => {
    let raiz: string;
    let vault: string;
    let orca: { bin: string; log: string; cfg: string };
    let env: NodeJS.ProcessEnv;

    const brain = (args: string[]) =>
        spawnSync(BIN_BRAIN, args, { cwd: REPO_ROOT, env, encoding: "utf-8" });

    function foco(args: string[] = []): Foco {
        const res = brain(["foco", "--json", ...args]);
        assert.equal(res.status, 0, res.stderr);
        return JSON.parse(res.stdout) as Foco;
    }

    function configurar(parcial: Partial<FakeCfg>): void {
        const atual: FakeCfg = existsSync(orca.cfg)
            ? (JSON.parse(readFileSync(orca.cfg, "utf-8")) as FakeCfg)
            : { events: EVENTOS, descricoes: {}, listExit: 0, getFalha: [] };
        writeFileSync(orca.cfg, JSON.stringify({ ...atual, ...parcial }), "utf-8");
    }

    const chamadas = (tipo: "list" | "get") =>
        readFileSync(orca.log, "utf-8").trim().split("\n").filter((l) => l.includes(`"${tipo}"`)).length;

    beforeEach(() => {
        raiz = mkdtempSync(join(tmpdir(), "brain-foco-"));
        vault = join(raiz, "vault");
        orca = criarOrcaFalso(raiz);
        configurar({
            descricoes: { m1: "☐ meta item", a1: "☐ fazer A\n🔗 https://a.dev", b1: "☐ fazer B" },
        });
        env = { ...process.env, TZ: "America/Sao_Paulo", BRAIN_HOME: vault, BRAIN_ORCA_BIN: orca.bin, BRAIN_AGORA: "2026-12-17T10:00:00-03:00" };
        assert.equal(brain(["init"]).status, 0);
    });

    afterEach(() => {
        rmSync(raiz, { recursive: true, force: true });
    });

    it("hoje traz o checklist da descrição e só busca a descrição de hoje e da Meta", () => {
        const f = foco();
        assert.equal(f.hoje.data, "2026-12-17");
        assert.deepEqual(f.hoje.eventos.map((e) => e.titulo), ["Bloco A", "Bloco B"]);
        assert.deepEqual(f.hoje.eventos[0]?.checklist, [{ texto: "fazer A", feito: false }]);
        assert.deepEqual(f.hoje.eventos[0]?.links, ["https://a.dev"]);
        assert.equal(f.semana.meta?.titulo, "📌 Meta S6 · MCP");
        assert.deepEqual(f.semana.meta?.checklist, [{ texto: "meta item", feito: false }]);
        assert.equal(chamadas("get"), 3);
    });

    it("a semana cobre os 7 dias seguintes, sem a Meta", () => {
        const f = foco();
        assert.equal(f.semana.dias.length, 7);
        assert.equal(f.semana.dias[0]?.data, "2026-12-18");
        assert.deepEqual(f.semana.dias[0]?.eventos.map((e) => e.titulo), ["Amanhã"]);
        assert.ok(f.semana.dias.every((d) => d.eventos.every((e) => !e.titulo.startsWith("📌"))));
        assert.ok(f.semana.dias.every((d) => d.eventos.every((e) => e.titulo !== "Longe demais")));
    });

    it("roadmap mais recente com próxima reunião; projeto sem roadmaps fica de fora", () => {
        for (const slug of ["p1", "p2"]) {
            const repo = join(raiz, "repos", slug);
            mkdirSync(repo, { recursive: true });
            assert.equal(brain(["projetos", "add", slug, "--nome", slug.toUpperCase(), "--repo", repo]).status, 0);
        }
        const projetoMd = join(vault, "projetos", "p1", "projeto.md");
        writeFileSync(projetoMd, readFileSync(projetoMd, "utf-8").replace(/^status:/m, "reuniao: terça\nstatus:"), "utf-8");
        const roadmaps = join(vault, "projetos", "p1", "roadmaps");
        mkdirSync(roadmaps, { recursive: true });
        writeFileSync(join(roadmaps, "semana-2026-12-07.md"), "- [ ] velha\n", "utf-8");
        writeFileSync(join(roadmaps, "semana-2026-12-14.md"), "- [x] feita\n- [ ] x\n- [ ] y\n", "utf-8");

        const [r, ...resto] = foco().aberto.roadmaps;
        assert.equal(resto.length, 0);
        assert.equal(r?.slug, "p1");
        assert.equal(r?.arquivo, "projetos/p1/roadmaps/semana-2026-12-14.md");
        assert.deepEqual([r?.feitas, r?.total, r?.faltam], [1, 3, ["x", "y"]]);
        assert.equal(r?.proximaReuniao, "2026-12-22");
    });

    it("pendências: só abertas com prazo até hoje+7", () => {
        const add = (texto: string, prazo?: string) =>
            brain(["pendencias", "adicionar", "--categoria", "Pessoal", "--texto", texto, ...(prazo ? ["--prazo", prazo] : [])]);
        add("perto", "2026-12-20");
        add("longe", "2026-12-30");
        add("sem prazo");
        const feita = add("feita", "2026-12-19");
        const id = /\(([0-9a-f]+)\)/.exec(feita.stdout)?.[1];
        assert.ok(id !== undefined, feita.stdout);
        assert.equal(brain(["pendencias", "concluir", "--id", id]).status, 0);

        assert.deepEqual(foco().aberto.pendencias.map((p) => p.texto), ["perto"]);
    });

    it("usa o cache por 15 min; --atualizar força a busca", () => {
        foco();
        foco();
        assert.equal(chamadas("list"), 1);
        foco(["--atualizar"]);
        assert.equal(chamadas("list"), 2);
    });

    it("Orca fora do ar: sai 0 com o cache e o erro; sem cache, seções vazias", () => {
        configurar({ listExit: 1 });
        const vazio = foco();
        assert.notEqual(vazio.erro, null);
        assert.deepEqual(vazio.hoje.eventos, []);

        configurar({ listExit: 0 });
        foco(["--atualizar"]);
        configurar({ listExit: 1 });
        const doCache = foco(["--atualizar"]);
        assert.notEqual(doCache.erro, null);
        assert.deepEqual(doCache.hoje.eventos.map((e) => e.titulo), ["Bloco A", "Bloco B"]);
    });

    function projetoComRoadmap(slug: string, reuniao: string | null): void {
        const repo = join(raiz, "repos", slug);
        mkdirSync(repo, { recursive: true });
        assert.equal(brain(["projetos", "add", slug, "--nome", slug, "--repo", repo]).status, 0);
        if (reuniao !== null) {
            const md = join(vault, "projetos", slug, "projeto.md");
            writeFileSync(md, readFileSync(md, "utf-8").replace(/^status:/m, `reuniao: ${reuniao}\nstatus:`), "utf-8");
        }
        mkdirSync(join(vault, "projetos", slug, "roadmaps"), { recursive: true });
        writeFileSync(join(vault, "projetos", slug, "roadmaps", "semana-2026-12-14.md"), "- [ ] t\n", "utf-8");
    }

    it("no dia da reunião, a próxima reunião é hoje; sem reuniao, null", () => {
        projetoComRoadmap("ic", "terça");
        projetoComRoadmap("livre", null);
        env = { ...env, BRAIN_AGORA: "2026-12-22T10:00:00-03:00" };
        const porSlug = Object.fromEntries(foco().aberto.roadmaps.map((r) => [r.slug, r.proximaReuniao]));
        assert.deepEqual(porSlug, { ic: "2026-12-22", livre: null });
    });

    it("Orca fora do ar no dia seguinte: não mostra o checklist de ontem como hoje", () => {
        foco();
        configurar({ listExit: 1 });
        env = { ...env, BRAIN_AGORA: "2026-12-18T10:00:00-03:00" };
        const f = foco();
        assert.notEqual(f.erro, null);
        assert.equal(f.hoje.data, "2026-12-18");
        assert.deepEqual(f.hoje.eventos.map((e) => e.titulo), ["Amanhã"]);
        assert.ok(f.semana.dias.every((d) => d.data > "2026-12-18"));
    });

    it("Orca fora do ar: roadmaps e pendências continuam vindo dos arquivos", () => {
        configurar({ listExit: 1 });
        projetoComRoadmap("ic", "terça");
        brain(["pendencias", "adicionar", "--categoria", "Pessoal", "--texto", "vence logo", "--prazo", "2026-12-18"]);
        const f = foco();
        assert.deepEqual(f.aberto.roadmaps.map((r) => r.slug), ["ic"]);
        assert.deepEqual(f.aberto.pendencias.map((p) => p.texto), ["vence logo"]);
    });

    it("falha no get de um evento não derruba os outros", () => {
        configurar({ getFalha: ["b1"] });
        const f = foco();
        assert.deepEqual(f.hoje.eventos[0]?.checklist, [{ texto: "fazer A", feito: false }]);
        assert.deepEqual(f.hoje.eventos[1]?.checklist, []);
    });
});
