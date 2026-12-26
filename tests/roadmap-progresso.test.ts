import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";

import { initVault } from "../src/vault/init.js";
import { contextoProgresso, gravarProgresso, projetosComProgresso } from "../src/vault/roadmap-progresso.js";

// Quinta; a reunião é terça 22/12, então o ciclo é 23–29/12 e o arquivo é o da segunda 21/12.
const AGORA = new Date("2026-12-24T18:00:00-03:00");
const ROADMAP = `# Roadmap

## Tarefas
- [ ] Fazer o commit do rover
- [x] Já marcada
- [ ] Mandar os vídeos ao professor
- [ ] Publicar no site
`;

let raiz: string;
let vault: string;
let repo: string;
let hash: string;

function commit(mensagem: string, data: string): string {
    execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false",
        "commit", "-q", "--allow-empty", "-m", mensagem], { env: { ...process.env, GIT_AUTHOR_DATE: data, GIT_COMMITTER_DATE: data } });
    return execFileSync("git", ["-C", repo, "rev-parse", "--short", "HEAD"], { encoding: "utf-8" }).trim();
}

const arquivo = (): string => join(vault, "projetos", "ic", "roadmaps", "semana-2026-12-21.md");
const ler = (): string => readFileSync(arquivo(), "utf-8");

beforeEach(() => {
    raiz = mkdtempSync(join(tmpdir(), "brain-progresso-"));
    vault = join(raiz, "vault");
    repo = join(raiz, "repo");
    process.env["BRAIN_HOME"] = vault;
    initVault();
    execFileSync("git", ["init", "-q", repo]);
    commit("antes da reunião", "2026-12-20T10:00:00-03:00");
    hash = commit("feat: rover\n\nMalha OmniLRS, licença BSD-3.", "2026-12-23T10:00:00-03:00");
    const dir = join(vault, "projetos", "ic");
    mkdirSync(join(dir, "roadmaps"), { recursive: true });
    mkdirSync(join(dir, "log"), { recursive: true });
    writeFileSync(join(dir, "projeto.md"), `---\nnome: IC\nrepo: ${repo}\nstatus: ativo\nritmo: semanal\nreuniao: terça\n---\n`);
    writeFileSync(arquivo(), ROADMAP);
    writeFileSync(join(dir, "log", "2026-12-23.md"), "## 14:21 · Resumo da sessão\nSite publicado.\n");
});

afterEach(() => {
    delete process.env["BRAIN_HOME"];
    rmSync(raiz, { recursive: true, force: true });
});

describe("roadmap marca sozinho o que tem prova", () => {
    it("o contexto traz tarefas abertas e só as provas do ciclo", () => {
        const ctx = JSON.parse(contextoProgresso("ic", { agora: AGORA })) as {
            tarefas: { indice: number; texto: string }[]; provas: { id: string; texto: string }[];
        };
        assert.deepEqual(ctx.tarefas.map((t) => t.texto),
            ["Fazer o commit do rover", "Mandar os vídeos ao professor", "Publicar no site"]);
        assert.match(ctx.provas.find((p) => p.id === hash)?.texto ?? "", /licença BSD-3/);
        assert.deepEqual(ctx.provas.map((p) => p.id).sort(), [hash, "2026-12-23 14:21"].sort());
    });

    it("marca com a prova e deixa o resto intacto", () => {
        contextoProgresso("ic", { agora: AGORA });
        assert.equal(gravarProgresso("ic", [
            { indice: 0, provas: [hash] },
            { indice: 2, provas: ["2026-12-23 14:21"] },
        ]), 2);
        assert.equal(ler().replace(/\n---\nProjeto:[\s\S]*$/, ""), ROADMAP
            .replace("- [ ] Fazer o commit do rover", `- [x] Fazer o commit do rover (commit ${hash})`)
            .replace("- [ ] Publicar no site", "- [x] Publicar no site (log 2026-12-23 14:21)"));
    });

    it("a que foi desmarcada à mão não volta a ser marcada", () => {
        contextoProgresso("ic", { agora: AGORA });
        gravarProgresso("ic", [{ indice: 0, provas: [hash] }]);
        writeFileSync(arquivo(), ler().replace("- [x] Fazer", "- [ ] Fazer"));
        commit("feat: outro", "2026-12-24T10:00:00-03:00");
        assert.doesNotMatch(contextoProgresso("ic", { agora: AGORA }), /Fazer o commit do rover/);
        gravarProgresso("ic", [{ indice: 0, provas: [hash] }]);
        assert.match(ler(), /- \[ \] Fazer o commit do rover/);
    });

    it("prova inventada, de fora do ciclo ou ausente não marca nada", () => {
        contextoProgresso("ic", { agora: AGORA });
        assert.equal(gravarProgresso("ic", [
            { indice: 0, provas: ["abc1234"] },
            { indice: 1, provas: [] },
            { indice: 2, provas: [hash, "2026-12-20 10:00"] },
            { indice: 9, provas: [hash] },
        ]), 0);
        assert.equal(ler(), ROADMAP);
    });

    it("roadmap editado enquanto o modelo pensava não é tocado", () => {
        contextoProgresso("ic", { agora: AGORA });
        writeFileSync(arquivo(), `${ROADMAP}- [ ] Tarefa nova\n`);
        assert.equal(gravarProgresso("ic", [{ indice: 0, provas: [hash] }]), 0);
        assert.match(ler(), /- \[ \] Fazer o commit/);
    });

    it("só entra na rodada com prova nova e tarefa aberta", () => {
        assert.deepEqual(projetosComProgresso(AGORA), ["ic"]);
        contextoProgresso("ic", { agora: AGORA });
        gravarProgresso("ic", []);
        assert.deepEqual(projetosComProgresso(AGORA), []);
        commit("feat: outro", "2026-12-24T10:00:00-03:00");
        assert.deepEqual(projetosComProgresso(AGORA), ["ic"]);
        writeFileSync(arquivo(), "- [x] tudo feito\n");
        assert.deepEqual(projetosComProgresso(AGORA), []);
    });

    it("uma semana passada pode ser conferida pela data do arquivo", () => {
        commit("feat: tarde demais", "2026-12-30T10:00:00-03:00");
        const ctx = contextoProgresso("ic", { agora: new Date("2027-01-10T12:00:00-03:00"), semana: "2026-12-21" });
        assert.match(ctx, new RegExp(hash));
        assert.doesNotMatch(ctx, /tarde demais/);
    });
});
