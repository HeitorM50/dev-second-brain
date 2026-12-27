import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";

import { listarPendenciasAte } from "../src/vault/caixa.js";
import { frasesDoEstado } from "../src/vault/conferir.js";
import { gravarCarimboEstado, writeEstado } from "../src/vault/estado.js";
import { commitVault } from "../src/vault/git.js";
import { initVault } from "../src/vault/init.js";
import { painelPath } from "../src/vault/painel.js";
import { listarPendencias, pendenciasPath } from "../src/vault/pendencias.js";
import { addProject, getProject } from "../src/vault/projects.js";

const REPO_ROOT = resolve(import.meta.dirname, "..");
const BIN_BRAIN = join(REPO_ROOT, "bin", "brain");
const estado = (frase: string): string =>
    `# Estado — Lab\n\n## Onde parei\n- ${frase}\n\n## Próximo passo\n- Commitar \`a.ts\`.\n\n## Em aberto\n- (nada)\n`;
const FALSA = estado("`a.ts` segue sem commit.");
const VERDADEIRA = estado("Tela pronta.");

/** Impressão digital de tudo o que há na pasta, com o `.git` incluído. */
function digital(pasta: string): string {
    const hash = createHash("sha256");
    for (const nome of (readdirSync(pasta, { recursive: true }) as string[]).sort()) {
        const caminho = join(pasta, nome);
        let conteudo: Buffer | string = "pasta";
        try {
            conteudo = readFileSync(caminho);
        } catch {
            // é pasta
        }
        hash.update(nome).update(conteudo);
    }
    return hash.digest("hex");
}

describe("brain conferir", () => {
    let raiz: string;
    let repo: string;
    let vault: string;
    let anterior: string | undefined;

    beforeEach(() => {
        anterior = process.env["BRAIN_HOME"];
        raiz = realpathSync(mkdtempSync(join(tmpdir(), "brain-conferir-cmd-")));
        vault = join(raiz, "vault");
        repo = join(raiz, "repo");
        process.env["BRAIN_HOME"] = vault;
        mkdirSync(repo);
        git("init", "-q", "-b", "main");
        writeFileSync(join(repo, "a.ts"), "a\n");
        git("add", "-A");
        git("commit", "-q", "-m", "inicial");
        initVault();
        addProject({ slug: "lab", nome: "Lab", repo });
    });
    afterEach(() => {
        if (anterior === undefined) delete process.env["BRAIN_HOME"];
        else process.env["BRAIN_HOME"] = anterior;
        rmSync(raiz, { recursive: true, force: true });
    });

    function git(...args: string[]): void {
        execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@local", "-c", "commit.gpgsign=false", ...args]);
    }
    function brain(args: string[], input = "", env: NodeJS.ProcessEnv = {}) {
        return spawnSync(BIN_BRAIN, args, {
            cwd: REPO_ROOT, input, encoding: "utf-8",
            env: { ...process.env, BRAIN_HOME: vault, HOME: raiz, BRAIN_HOOKS_DISABLED: "", ...env },
        });
    }
    function definir(texto: string): void {
        writeEstado("lab", texto);
        commitVault("teste");
    }
    const abrir = (env: NodeJS.ProcessEnv = {}): string => brain(["hook", "session-start"], JSON.stringify({ cwd: repo }), env).stdout;

    it("mostra a frase, a evidência e o grau; ordem em Próximo passo não conta", () => {
        definir(FALSA);
        const r = brain(["conferir", "lab"]);
        assert.equal(r.status, 0);
        assert.match(r.stdout, /\[contradiz\] "`a\.ts` segue sem commit\."\n\s+→ já no git/);
        assert.match(r.stdout, /1 contradiz · 0 suspeito/);
        const json = JSON.parse(brain(["conferir", "--json"]).stdout) as { achados: { regra: string; projeto: string }[] };
        assert.deepEqual(json.achados.map((a) => [a.projeto, a.regra]), [["lab", "arquivo-sem-commit"]]);
    });

    it("saídas: 1 sem projeto, 2 uso errado; arquivado só quando pedido pelo nome", () => {
        definir(FALSA);
        assert.equal(brain(["conferir", "nao-existe"]).status, 1);
        assert.equal(brain(["conferir", "--errado"]).status, 2);
        assert.equal(brain(["projetos", "status", "lab", "arquivado"]).status, 0);
        assert.match(brain(["conferir"]).stdout, /^0 projeto/);
        assert.match(brain(["conferir", "lab"]).stdout, /1 contradiz/);
    });

    it("não muda um byte do vault nem do repositório, e não roda o fsmonitor dele", () => {
        definir(FALSA);
        const armadilha = join(raiz, "armadilha.sh");
        writeFileSync(armadilha, `#!/bin/sh\ntouch ${join(raiz, "rodou")}\n`);
        chmodSync(armadilha, 0o755);
        git("config", "core.fsmonitor", armadilha);
        writeFileSync(join(repo, "a.ts"), "a\n"); // mesmo conteúdo, data nova: o git quer regravar o índice
        const antes = [digital(vault), digital(repo)];
        assert.equal(brain(["conferir", "--todas"]).status, 0);
        assert.deepEqual([digital(vault), digital(repo)], antes);
        assert.equal(existsSync(join(raiz, "rodou")), false);
    });

    it("a sessão recebe o aviso logo depois do estado, e nada muda sem contradição", () => {
        definir(FALSA);
        const contexto = (JSON.parse(abrir()) as { hookSpecificOutput: { additionalContext: string } }).hookSpecificOutput.additionalContext;
        assert.match(contexto, /\(nada\)\n\n## Conferência automática do estado\n/);
        assert.match(contexto, /- "`a\.ts` segue sem commit\." → já no git/);
        definir(VERDADEIRA);
        assert.doesNotMatch(abrir(), /Conferência/);
    });

    it("no máximo três avisos, e a frase vai numa linha só, cortada", () => {
        definir(estado(["a", "b", "c", "d"].map((x) => `\`a.ts\` sem commit, parte ${x} ${"longa ".repeat(60)}.`).join("\n- ")));
        const contexto = (JSON.parse(abrir()) as { hookSpecificOutput: { additionalContext: string } }).hookSpecificOutput.additionalContext;
        const avisos = contexto.split("## Conferência")[1]!.split("\n").filter((l) => l.startsWith("- \""));
        assert.equal(avisos.length, 3);
        assert.ok(avisos.every((l) => l.length < 300));
        assert.match(contexto, /- Mais 1: `brain conferir lab`/);
    });

    it("git travado ou quebrado: a sessão abre com o estado inteiro e sem aviso", () => {
        definir(FALSA);
        const bin = join(raiz, "bin");
        mkdirSync(bin);
        for (const corpo of ["exec sleep 20", "exit 128"]) {
            writeFileSync(join(bin, "git"), `#!/bin/sh\n${corpo}\n`);
            chmodSync(join(bin, "git"), 0o755);
            const inicio = Date.now();
            const saida = abrir({ PATH: `${bin}:${process.env["PATH"]}` });
            assert.ok(Date.now() - inicio < 6_000, "a abertura esperou demais");
            assert.match(saida, /segue sem commit/);
            assert.doesNotMatch(saida, /Conferência/);
        }
    });

    it("estado --com-notas avisa abaixo do separador; sem a opção, sai só o estado", () => {
        definir(FALSA);
        assert.equal(brain(["estado", "lab"]).stdout, FALSA);
        assert.match(brain(["estado", "lab", "--com-notas"]).stdout, /não faz parte do estado\.md\.\)\n\n## Conferência/);
    });

    it("painel: uma linha só quando há contradição", () => {
        definir(FALSA);
        assert.equal(brain(["painel"]).status, 0);
        assert.match(readFileSync(painelPath(), "utf-8"), /> Estado que não bate com o repositório: Lab \(1\) — `brain conferir`/);
        definir(VERDADEIRA);
        brain(["painel"]);
        assert.doesNotMatch(readFileSync(painelPath(), "utf-8"), /não bate/);
    });

    it("projetos status troca só a linha, tira do painel e cala o prazo, sem esconder a pendência", () => {
        commitVault("teste"); // o primeiro commit acrescenta o link do projeto na nota
        const arquivo = join(vault, "projetos", "lab", "projeto.md");
        const antes = readFileSync(arquivo, "utf-8");
        writeFileSync(pendenciasPath(), "# Pendências\n\n## Lab\n- [ ] entregar (📅 2026-01-02)\n\n## Pessoal\n- [ ] médico (📅 2026-01-02)\n");
        brain(["painel"]);
        assert.match(readFileSync(painelPath(), "utf-8"), /projetos\/lab\/estado/);
        assert.deepEqual(listarPendenciasAte("2026-12-31").map((p) => p.titulo), ["entregar", "médico"]);

        const r = brain(["projetos", "status", "lab", "arquivado"]);
        assert.equal(r.status, 0, r.stderr);
        assert.equal(readFileSync(arquivo, "utf-8"), antes.replace("status: ativo", "status: arquivado"));
        assert.doesNotMatch(readFileSync(painelPath(), "utf-8"), /projetos\/lab\/estado/);
        assert.deepEqual(listarPendenciasAte("2026-12-31").map((p) => p.titulo), ["médico"]);
        assert.ok(listarPendencias().some((c) => c.nome === "Lab"));
        assert.equal(execFileSync("git", ["-C", vault, "status", "--porcelain"], { encoding: "utf-8" }), "");

        assert.match(brain(["projetos", "status", "lab", "arquivado"]).stdout, /já estava/);
        assert.equal(brain(["projetos", "status", "lab", "encerrado"]).status, 2);
        assert.equal(brain(["projetos", "status", "outro", "ativo"]).status, 1);
        assert.equal(brain(["projetos", "status", "lab", "ativo"]).status, 0);
        assert.equal(readFileSync(arquivo, "utf-8"), antes);
    });

    it("projeto.md sem a linha status recebe uma", () => {
        const arquivo = join(vault, "projetos", "lab", "projeto.md");
        writeFileSync(arquivo, `---\nnome: Lab\nrepo: ${repo}\n---\n\nstatus: texto do corpo\n`);
        assert.equal(brain(["projetos", "status", "lab", "pausado"]).status, 0);
        assert.equal(getProject("lab")?.status, "pausado");
        assert.match(readFileSync(arquivo, "utf-8"), /status: texto do corpo/);
    });

    it("carimbos gravados por vários processos ao mesmo tempo não se perdem nem quebram o JSON", async () => {
        const modulo = join(REPO_ROOT, "src", "vault", "estado.ts");
        const codigo = `import { gravarCarimboEstado } from ${JSON.stringify(modulo)};
            for (let i = 0; i < 15; i++) gravarCarimboEstado("p" + process.argv[1] + "-" + i, new Date(0));`;
        const processos = [1, 2, 3, 4].map((n) => new Promise<number | null>((pronto) => {
            spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", codigo, String(n)], { cwd: REPO_ROOT, stdio: "ignore" })
                .on("exit", pronto);
        }));
        assert.deepEqual(await Promise.all(processos), [0, 0, 0, 0]);
        for (const nome of ["estado-carimbo.json", "estado-hash.json"]) {
            const dados = JSON.parse(readFileSync(join(vault, ".brain", nome), "utf-8")) as Record<string, string>;
            assert.equal(Object.keys(dados).length, 60, nome);
        }
        gravarCarimboEstado("lab", new Date(0));
    });

    it("separa frases sem quebrar em nomes de arquivo, e junta a lista ao item que termina em dois-pontos", () => {
        assert.deepEqual(frasesDoEstado([
            "## Onde parei (23/dez)",
            "- Mudei `src/a.ts`. Versão v0.2.0 no ar.",
            "- Commits, sem push:",
            "  - `abc1234`: um",
            "- [x] Feito.",
            "```",
            "- código",
            "```",
            "## Próximo passo",
            "- Ordem.",
        ].join("\n")), ["Mudei `src/a.ts`.", "Versão v0.2.0 no ar.", "Commits, sem push: `abc1234`: um"]);
    });
});
