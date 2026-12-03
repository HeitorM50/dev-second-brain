import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
    appendFileSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    rmSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { esfriando, ultimaAtividade } from "../src/vault/atividade.js";
import { writeEstado } from "../src/vault/estado.js";
import { initVault } from "../src/vault/init.js";
import { appendLog } from "../src/vault/log.js";
import { painelPath, renderSection } from "../src/vault/painel.js";
import { addProject, getProject } from "../src/vault/projects.js";

const REPO_ROOT = resolve(import.meta.dirname, "..");
const BIN_BRAIN = join(REPO_ROOT, "bin", "brain");

function createRepoWithCommit(
    parentDir: string,
    name: string,
    commitIsoDate: string | null,
): string {
    const repoDir = join(parentDir, name);
    mkdirSync(repoDir, { recursive: true });
    execFileSync("git", ["-C", repoDir, "init", "-q"]);
    if (commitIsoDate !== null) {
        execFileSync(
            "git",
            [
                "-C",
                repoDir,
                "-c",
                "user.name=teste",
                "-c",
                "user.email=teste@local",
                "-c",
                "commit.gpgsign=false",
                "commit",
                "-q",
                "--allow-empty",
                "-m",
                "commit inicial",
            ],
            {
                env: {
                    ...process.env,
                    GIT_AUTHOR_DATE: commitIsoDate,
                    GIT_COMMITTER_DATE: commitIsoDate,
                },
            },
        );
    }
    return repoDir;
}

function runBrain(
    args: string[],
    env: NodeJS.ProcessEnv,
): { status: number | null; stdout: string; stderr: string } {
    const res = spawnSync(BIN_BRAIN, args, {
        cwd: REPO_ROOT,
        env,
        encoding: "utf-8",
    });
    return {
        status: res.status,
        stdout: res.stdout ?? "",
        stderr: res.stderr ?? "",
    };
}

describe("painel (renderSection)", () => {
    let tempRoot: string;
    let vaultDir: string;
    let prevBrainHome: string | undefined;

    beforeEach(() => {
        prevBrainHome = process.env["BRAIN_HOME"];
        tempRoot = mkdtempSync(join(tmpdir(), "brain-painel-test-"));
        vaultDir = join(tempRoot, "vault");
        process.env["BRAIN_HOME"] = vaultDir;
    });

    afterEach(() => {
        if (prevBrainHome === undefined) {
            delete process.env["BRAIN_HOME"];
        } else {
            process.env["BRAIN_HOME"] = prevBrainHome;
        }
        rmSync(tempRoot, { recursive: true, force: true });
    });

    it("acrescenta seção ausente ao fim e preserva texto livre byte a byte em execuções repetidas", () => {
        initVault();
        const file = painelPath();
        const cabecalhoOriginal = readFileSync(file, "utf-8");
        const textoLivre1 = "texto meu, não apague — linha com espaços   \n";
        appendFileSync(file, textoLivre1, "utf-8");

        renderSection("projetos", "## Projetos ativos\n\n- A");
        const textoEntreSecoes = "\nnota manual entre seções\r\ncom CRLF preservado\n";
        appendFileSync(file, textoEntreSecoes, "utf-8");
        renderSection("esfriando", "## Esfriando\n\nNenhum projeto esfriando.");
        const textoFinal = "\nrodapé escrito à mão pelo Heitor\n";
        appendFileSync(file, textoFinal, "utf-8");

        // Re-renderiza ambas as seções com conteúdo novo e depois repete
        renderSection("projetos", "## Projetos ativos\n\n- A atualizado");
        renderSection("esfriando", "## Esfriando\n\n- B — 10 dias (ritmo: semanal)");
        renderSection("projetos", "## Projetos ativos\n\n- A atualizado");

        const finalContent = readFileSync(file, "utf-8");
        const expected =
            cabecalhoOriginal +
            textoLivre1 +
            "\n<!-- brain:projetos:inicio -->\n> [!abstract] Projetos ativos\n> - A atualizado\n<!-- brain:projetos:fim -->\n" +
            textoEntreSecoes +
            "\n<!-- brain:esfriando:inicio -->\n> [!warning] Esfriando\n> - B — 10 dias (ritmo: semanal)\n<!-- brain:esfriando:fim -->\n" +
            textoFinal;

        assert.equal(finalContent, expected);
    });

    it("cria Início.md se ainda não existir e lança erro se marcador estiver incompleto", () => {
        renderSection("pendencias", "- comprar café");
        const content = readFileSync(painelPath(), "utf-8");
        assert.equal(
            content,
            "<!-- brain:pendencias:inicio -->\n- comprar café\n<!-- brain:pendencias:fim -->\n",
        );

        writeFileSync(painelPath(), "<!-- brain:quebrada:inicio -->\nsem fechamento\n", "utf-8");
        assert.throws(() => renderSection("quebrada", "x"), /marcador de fechamento/i);
    });
});

describe("atividade e esfriando", () => {
    let tempRoot: string;
    let vaultDir: string;
    let prevBrainHome: string | undefined;

    beforeEach(() => {
        prevBrainHome = process.env["BRAIN_HOME"];
        tempRoot = mkdtempSync(join(tmpdir(), "brain-atividade-test-"));
        vaultDir = join(tempRoot, "vault");
        process.env["BRAIN_HOME"] = vaultDir;
        initVault();
    });

    afterEach(() => {
        if (prevBrainHome === undefined) {
            delete process.env["BRAIN_HOME"];
        } else {
            process.env["BRAIN_HOME"] = prevBrainHome;
        }
        rmSync(tempRoot, { recursive: true, force: true });
    });

    it("lida com repo inexistente e repo sem commits sem lançar erro", () => {
        const missingRepo = join(tempRoot, "nao-existe");
        const emptyRepo = createRepoWithCommit(tempRoot, "sem-commits", null);

        const pMissing = addProject({ slug: "fantasma", repo: missingRepo, ritmo: "semanal" });
        const pEmpty = addProject({ slug: "vazio", repo: emptyRepo, ritmo: "semanal" });

        const actMissing = ultimaAtividade(pMissing);
        assert.equal(actMissing.quando, null);
        assert.equal(actMissing.fonte, null);
        assert.match(actMissing.erro ?? "", /não encontrado/i);

        const actEmpty = ultimaAtividade(pEmpty);
        assert.equal(actEmpty.quando, null);
        assert.equal(actEmpty.fonte, null);
        assert.match(actEmpty.erro ?? "", /sem commits/i);
    });

    it("escolhe a data mais recente entre git e log, calcula dias com datas forjadas e ordena do mais atrasado ao menos", () => {
        const agora = new Date("2026-12-02T12:00:00Z");

        const repoMuitoVelho = createRepoWithCommit(tempRoot, "muito-velho", "2026-11-01T10:00:00Z"); // 31d (ritmo 7 -> excesso 24)
        const repoDiarioAtrasado = createRepoWithCommit(tempRoot, "diario-atrasado", "2026-11-22T10:00:00Z"); // 10d (ritmo 1 -> excesso 9)
        const repoLimite = createRepoWithCommit(tempRoot, "no-limite", "2026-11-25T10:00:00Z"); // 7d (ritmo 7 -> atrasado: false)
        const repoComLogNovo = createRepoWithCommit(tempRoot, "log-novo", "2026-10-01T10:00:00Z"); // commit velho, mas log recente
        const repoPausado = createRepoWithCommit(tempRoot, "pausado-repo", "2026-01-01T10:00:00Z");

        addProject({ slug: "muito-velho", repo: repoMuitoVelho, ritmo: "semanal" });
        addProject({ slug: "diario-atrasado", repo: repoDiarioAtrasado, ritmo: "diario" });
        addProject({ slug: "no-limite", repo: repoLimite, ritmo: "semanal" });
        addProject({ slug: "log-novo", repo: repoComLogNovo, ritmo: "semanal" });
        addProject({ slug: "pausado-proj", repo: repoPausado, ritmo: "semanal" });
        addProject({ slug: "sem-repo", repo: join(tempRoot, "inexistente"), ritmo: "semanal" });

        // Marca pausado-proj como pausado diretamente no projeto.md
        const pausadoPath = join(vaultDir, "projetos", "pausado-proj", "projeto.md");
        writeFileSync(
            pausadoPath,
            readFileSync(pausadoPath, "utf-8").replace("status: ativo", "status: pausado"),
            "utf-8",
        );

        // Log mais recente que o commit em log-novo (2 dias antes de `agora`)
        appendLog("log-novo", {
            titulo: "sessão recente",
            corpo: "trabalhei nisso",
            quando: new Date("2026-11-30T10:00:00"),
        });

        const logProj = getProject("log-novo");
        assert.ok(logProj !== null);
        const actLog = ultimaAtividade(logProj);
        assert.equal(actLog.fonte, "log");
        assert.ok(actLog.quando !== null);

        const lista = esfriando(agora);

        // pausado-proj não entra
        assert.equal(lista.some((i) => i.project.slug === "pausado-proj"), false);

        // Ordem: muito-velho (+24), diario-atrasado (+9), no-limite (0), log-novo (-5), sem-repo (null)
        assert.deepEqual(
            lista.map((i) => i.project.slug),
            ["muito-velho", "diario-atrasado", "no-limite", "log-novo", "sem-repo"],
        );

        assert.equal(lista[0]?.dias, 31);
        assert.equal(lista[0]?.atrasado, true);

        assert.equal(lista[1]?.dias, 10);
        assert.equal(lista[1]?.atrasado, true);

        assert.equal(lista[2]?.dias, 7);
        assert.equal(lista[2]?.atrasado, false);

        assert.equal(lista[3]?.atrasado, false);
        assert.ok((lista[3]?.dias ?? 99) <= 2);

        assert.equal(lista[4]?.dias, null);
        assert.equal(lista[4]?.atrasado, false);
        assert.match(lista[4]?.erro ?? "", /não encontrado/i);
    });

    it("ignora arquivo de log com data impossível no nome (ex.: 2026-02-31.md)", () => {
        const repoAntigo = createRepoWithCommit(tempRoot, "log-invalido", "2026-01-15T10:00:00Z");
        const proj = addProject({ slug: "log-invalido", repo: repoAntigo, ritmo: "semanal" });

        const logDir = join(vaultDir, "projetos", "log-invalido", "log");
        mkdirSync(logDir, { recursive: true });
        writeFileSync(
            join(logDir, "2026-02-31.md"),
            "## 10:00 · data impossível\nnão deve virar março\n",
            "utf-8",
        );

        const act = ultimaAtividade(proj);
        assert.equal(act.fonte, "git");
        assert.equal(act.quando?.toISOString(), "2026-01-15T10:00:00.000Z");
    });
});

describe("CLI brain esfriando e brain painel", () => {
    let tempRoot: string;
    let vaultDir: string;
    let env: NodeJS.ProcessEnv;

    beforeEach(() => {
        tempRoot = mkdtempSync(join(tmpdir(), "brain-painel-cli-test-"));
        vaultDir = join(tempRoot, "vault");
        env = { ...process.env, BRAIN_HOME: vaultDir };
    });

    afterEach(() => {
        rmSync(tempRoot, { recursive: true, force: true });
    });

    it("executa esfriando (tabela e --json) e painel duas vezes preservando texto livre e destacando saúde >24h", () => {
        assert.equal(runBrain(["init"], env).status, 0);

        const repoVelho = createRepoWithCommit(tempRoot, "velho", "2026-11-01T10:00:00Z");
        const repoRecente = createRepoWithCommit(
            tempRoot,
            "recente",
            new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(),
        );

        assert.equal(
            runBrain(["projetos", "add", "velho", "--repo", repoVelho, "--ritmo", "semanal"], env)
                .status,
            0,
        );
        assert.equal(
            runBrain(
                [
                    "projetos",
                    "add",
                    "recente",
                    "--nome",
                    "Projeto Recente",
                    "--repo",
                    repoRecente,
                    "--ritmo",
                    "semanal",
                ],
                env,
            ).status,
            0,
        );

        // Atualiza estado do projeto velho com um próximo passo customizado
        const prevHome = process.env["BRAIN_HOME"];
        process.env["BRAIN_HOME"] = vaultDir;
        try {
            writeEstado(
                "velho",
                [
                    "# Estado — velho",
                    "",
                    "## Onde parei",
                    "- Parei nos testes.",
                    "",
                    "## Próximo passo",
                    "- [x] Já concluído em minúscula.",
                    "- [X] Já concluído em maiúscula.",
                    "- [ ] Retomar refatoração do módulo X.",
                    "- Escrever documentação.",
                    "",
                ].join("\n"),
            );
        } finally {
            if (prevHome === undefined) {
                delete process.env["BRAIN_HOME"];
            } else {
                process.env["BRAIN_HOME"] = prevHome;
            }
        }

        // Grava saúde com um componente ok e outro falhando há mais de 24h
        const saudePath = join(vaultDir, ".brain", "saude.json");
        const ha48h = new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString();
        const agoraIso = new Date().toISOString();
        writeFileSync(
            saudePath,
            JSON.stringify(
                {
                    ollama: { ok: false, detail: "bge-m3 ausente", at: ha48h },
                    sync: { ok: true, at: agoraIso },
                },
                null,
                2,
            ),
            "utf-8",
        );

        // Texto livre do usuário no Início.md
        const inicioPath = join(vaultDir, "Início.md");
        appendFileSync(inicioPath, "texto meu, não apague\n", "utf-8");

        // brain esfriando (tabela e JSON)
        const esfTable = runBrain(["esfriando"], env);
        assert.equal(esfTable.status, 0, esfTable.stderr);
        assert.match(esfTable.stdout, /PROJETO\s+DIAS\s+RITMO\s+SITUAÇÃO/);
        assert.match(esfTable.stdout, /velho\s+\d+\s+semanal\s+esfriando/);
        assert.match(esfTable.stdout, /recente\s+0\s+semanal\s+ok/);

        const esfJson = runBrain(["esfriando", "--json"], env);
        assert.equal(esfJson.status, 0, esfJson.stderr);
        const parsed = JSON.parse(esfJson.stdout) as Array<{
            slug: string;
            atrasado: boolean;
            ritmo: string;
        }>;
        assert.equal(parsed.length, 2);
        assert.equal(parsed[0]?.slug, "velho");
        assert.equal(parsed[0]?.atrasado, true);
        assert.equal(parsed[1]?.slug, "recente");
        assert.equal(parsed[1]?.atrasado, false);

        // brain painel duas vezes
        const p1 = runBrain(["painel"], env);
        assert.equal(p1.status, 0, p1.stderr);
        const p2 = runBrain(["painel"], env);
        assert.equal(p2.status, 0, p2.stderr);

        const inicio = readFileSync(inicioPath, "utf-8");

        // Texto livre aparece exatamente uma vez
        const ocorrencias = inicio.split("texto meu, não apague").length - 1;
        assert.equal(ocorrencias, 1);

        // 3 seções presentes
        assert.match(inicio, /<!-- brain:projetos:inicio -->[\s\S]*<!-- brain:projetos:fim -->/);
        assert.match(inicio, /<!-- brain:esfriando:inicio -->[\s\S]*<!-- brain:esfriando:fim -->/);
        assert.match(inicio, /<!-- brain:saude:inicio -->[\s\S]*<!-- brain:saude:fim -->/);

        // Link Obsidian + próximo passo (ignorando itens concluídos [x]/[X])
        assert.match(inicio, /\[\[projetos\/velho\/estado\|velho\]\].*Retomar refatoração do módulo X\./);
        assert.doesNotMatch(inicio, /Já concluído/);
        assert.match(inicio, /\[\[projetos\/recente\/estado\|Projeto Recente\]\]/);

        // Esfriando contém velho no formato "N dias (ritmo: semanal)" e não contém recente
        const esfriandoBlock =
            /<!-- brain:esfriando:inicio -->([\s\S]*?)<!-- brain:esfriando:fim -->/.exec(inicio)?.[1] ?? "";
        assert.match(esfriandoBlock, /\[\[projetos\/velho\/estado\|velho\]\] — \d+ dias \(ritmo: semanal\)/);
        assert.doesNotMatch(esfriandoBlock, /Projeto Recente/);

        // Saúde destaca falha >24h
        const saudeBlock =
            /<!-- brain:saude:inicio -->([\s\S]*?)<!-- brain:saude:fim -->/.exec(inicio)?.[1] ?? "";
        assert.match(saudeBlock, /\*\*ollama: FALHA \(>24h\)\*\*.*bge-m3 ausente/);
        assert.match(saudeBlock, /- sync: ok/);

        // Commit no vault sem co-autor
        const gitLog = execFileSync("git", ["log", "--format=%s%n%b"], {
            cwd: vaultDir,
            encoding: "utf-8",
        });
        assert.match(gitLog, /painel: atualiza/);
        assert.doesNotMatch(gitLog, /Co-Authored-By/i);
    });
});
