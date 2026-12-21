// A lateral do Obsidian lê e marca propostas só pelo CLI: o teste exercita o CLI.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";

const brain = join(import.meta.dirname, "..", "bin", "brain");

describe("brain reels propostas", () => {
    let raiz: string;
    let vault: string;
    let front: string;
    let env: NodeJS.ProcessEnv;

    function cli(...args: string[]) {
        return spawnSync(brain, ["reels", "propostas", ...args], { env, encoding: "utf-8" });
    }

    function listar() {
        const res = cli("listar", "--json");
        assert.equal(res.status, 0, res.stderr);
        return JSON.parse(res.stdout);
    }

    beforeEach(() => {
        raiz = mkdtempSync(join(tmpdir(), "brain-propostas-"));
        vault = join(raiz, "vault");
        front = join(raiz, "lab");
        mkdirSync(join(vault, "reels"), { recursive: true });
        mkdirSync(join(vault, ".brain"), { recursive: true });
        execFileSync("git", ["init", "-q"], { cwd: vault });
        writeFileSync(join(vault, "reels/propostas.md"), [
            "# Propostas dos Reels",
            "",
            "- [ ] skill: Skill de commit \\[rápida\\] — Poupa tempo ([[reels/2026-12-21-AAA|Reel]]) <!-- id:aaaaaaaa -->",
            "- [x] hook: Já feita — Antiga ([[reels/2026-12-20-BBB|Reel]]) <!-- id:bbbbbbbb -->",
            "- [-] outro: Descartada — Ruim <!-- id:cccccccc -->",
            "- [ ] claude-md: Regra nova — Evita erro ([[reels/2026-12-21-DDD|Reel]]) <!-- id:dddddddd -->",
            "",
        ].join("\n"));
        const inbox = join(front, "inbox");
        mkdirSync(join(inbox, "aceitos"), { recursive: true });
        const item = (projeto: string, status: string) => [
            "# Transição suave", "", `- **projeto:** ${projeto}`, "- **tipo:** regra", `- **status:** ${status}`, "",
            "## Evidência", "", `- arquivo: \`${join(vault, "reels/2026-12-21-EEE.md")}\``, "",
        ].join("\n");
        writeFileSync(join(inbox, "2026-12-21-reels-transicao.md"), item("reels (Instagram)", "pendente"));
        writeFileSync(join(inbox, "2026-12-21-outro-projeto.md"), item("loja", "pendente"));
        writeFileSync(join(inbox, "aceitos/2026-12-01-reels-velho.md"), item("reels (Instagram)", "aceito"));
        writeFileSync(join(inbox, "_modelo.md"), item("reels", "pendente"));
        env = { ...process.env, BRAIN_HOME: vault, BRAIN_FRONT_SUPREMO_DIR: front };
    });

    afterEach(() => rmSync(raiz, { recursive: true, force: true }));

    it("lista só as abertas do setup e só os pendentes dos Reels na inbox do lab", () => {
        const lista = listar();
        assert.deepEqual(lista.setup, [
            { id: "aaaaaaaa", tipo: "skill", titulo: "Skill de commit [rápida]", porque: "Poupa tempo", nota: "reels/2026-12-21-AAA.md" },
            { id: "dddddddd", tipo: "claude-md", titulo: "Regra nova", porque: "Evita erro", nota: "reels/2026-12-21-DDD.md" },
        ]);
        assert.equal(lista.front.length, 1);
        assert.equal(lista.front[0].titulo, "Transição suave");
        assert.equal(lista.front[0].tipo, "regra");
        assert.equal(lista.front[0].nota, "reels/2026-12-21-EEE.md");
    });

    it("concluir vira [x], descartar vira [-], e a linha continua no arquivo", () => {
        assert.equal(cli("concluir", "--id", "aaaaaaaa", "--json").status, 0);
        assert.equal(cli("descartar", "--id", "dddddddd").status, 0);
        const md = readFileSync(join(vault, "reels/propostas.md"), "utf-8");
        assert.match(md, /^- \[x\] skill: Skill de commit/m);
        assert.match(md, /^- \[-\] claude-md: Regra nova/m);
        assert.deepEqual(listar().setup, []);
        const log = execFileSync("git", ["log", "--format=%s"], { cwd: vault, encoding: "utf-8" });
        assert.match(log, /reels: descarta proposta dddddddd/);
    });

    it("recusa id desconhecido ou inválido sem mexer no arquivo", () => {
        const antes = readFileSync(join(vault, "reels/propostas.md"), "utf-8");
        assert.notEqual(cli("concluir", "--id", "ffffffff").status, 0);
        assert.notEqual(cli("concluir", "--id", "../x").status, 0);
        assert.equal(cli("concluir").status, 2);
        assert.equal(readFileSync(join(vault, "reels/propostas.md"), "utf-8"), antes);
    });

    it("sem propostas.md nem front-supremo, devolve listas vazias", () => {
        rmSync(join(vault, "reels/propostas.md"));
        env.BRAIN_FRONT_SUPREMO_DIR = join(raiz, "nao-existe");
        assert.deepEqual(listar(), { setup: [], front: [] });
    });
});
