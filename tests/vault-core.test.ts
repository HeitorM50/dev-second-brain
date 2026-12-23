import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { ESTADO_MAX_LINHAS, readEstado, writeEstado } from "../src/vault/estado.js";
import { commitVault, ensureVaultRepo } from "../src/vault/git.js";
import { initVault } from "../src/vault/init.js";
import { appendLog } from "../src/vault/log.js";
import { brainHome, expandHome, internalDir, projectDir, projectsDir } from "../src/vault/paths.js";
import {
    addProject,
    getProject,
    listProjects,
    parseRitmoDias,
    projectForPath,
    projetosInvalidos,
} from "../src/vault/projects.js";

describe("vault core", () => {
    let tempRoot: string;
    let vaultDir: string;
    let prevBrainHome: string | undefined;

    beforeEach(() => {
        prevBrainHome = process.env["BRAIN_HOME"];
        tempRoot = mkdtempSync(join(tmpdir(), "brain-vault-test-"));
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

    it("paths resolve BRAIN_HOME, expandHome e validam slug contra path traversal", () => {
        assert.equal(brainHome(), vaultDir);
        assert.equal(internalDir(), join(vaultDir, ".brain"));
        assert.equal(projectsDir(), join(vaultDir, "projetos"));
        assert.equal(projectDir("meu-projeto-1"), join(vaultDir, "projetos", "meu-projeto-1"));
        assert.equal(expandHome("~/alguma-pasta"), join(homedir(), "alguma-pasta"));
        assert.equal(expandHome("~"), homedir());

        const invalidSlugs = ["", "../fora", "a/b", "Maiuscula", "com espaco", "ponto.md", "..", "a\\b"];
        for (const bad of invalidSlugs) {
            assert.throws(
                () => projectDir(bad),
                /Slug inválido/,
                `deveria rejeitar slug inválido: ${JSON.stringify(bad)}`,
            );
        }
    });

    it("parseRitmoDias normaliza palavras e números e rejeita valores inválidos", () => {
        assert.equal(parseRitmoDias("diario"), 1);
        assert.equal(parseRitmoDias("diário"), 1);
        assert.equal(parseRitmoDias("SEMANAL"), 7);
        assert.equal(parseRitmoDias("quinzenal"), 14);
        assert.equal(parseRitmoDias("mensal"), 30);
        assert.equal(parseRitmoDias("5"), 5);
        assert.equal(parseRitmoDias(" 12 "), 12);

        for (const bad of ["", "0", "-3", "anual", "abc"]) {
            assert.throws(() => parseRitmoDias(bad), /Ritmo inválido/);
        }
    });

    it("initVault é idempotente e preserva conteúdo já existente", () => {
        initVault();

        for (const name of ["Início.md", "caixa.md", "pendencias.md", "revisao-pendente.md"]) {
            assert.equal(existsSync(join(vaultDir, name)), true, `${name} deve existir`);
        }
        assert.equal(existsSync(projectsDir()), true);
        assert.equal(existsSync(internalDir()), true);
        assert.equal(existsSync(join(vaultDir, ".git")), true);

        const gitignore = readFileSync(join(vaultDir, ".gitignore"), "utf-8");
        assert.match(gitignore, /^\.brain\/$/m);

        // Segunda chamada não sobrescreve conteúdo e não gera novo commit
        writeFileSync(join(vaultDir, "caixa.md"), "# Caixa\n- item preservado\n", "utf-8");
        commitVault("teste: item na caixa");
        const countBefore = execFileSync("git", ["rev-list", "--count", "HEAD"], {
            cwd: vaultDir,
            encoding: "utf-8",
        }).trim();

        initVault();

        const countAfter = execFileSync("git", ["rev-list", "--count", "HEAD"], {
            cwd: vaultDir,
            encoding: "utf-8",
        }).trim();
        assert.equal(countAfter, countBefore);
        assert.match(readFileSync(join(vaultDir, "caixa.md"), "utf-8"), /item preservado/);
    });

    it("addProject cria projeto.md e estado.md, rejeita duplicata e lê comentários inline no frontmatter", () => {
        const repoPath = join(tempRoot, "repos", "heitor-docs");
        mkdirSync(repoPath, { recursive: true });

        const created = addProject({
            slug: "heitor-docs",
            nome: "Iniciação científica",
            repo: repoPath,
            ritmo: "semanal",
            reuniao: "Terça",
        });

        assert.equal(created.slug, "heitor-docs");
        assert.equal(created.nome, "Iniciação científica");
        assert.equal(created.repo, repoPath);
        assert.equal(created.status, "ativo");
        assert.equal(created.ritmoDias, 7);
        assert.equal(created.reuniao, "terça");
        assert.equal(created.sincronizar, true);

        assert.ok(readEstado("heitor-docs")?.includes("Iniciação científica"));
        assert.deepEqual(getProject("heitor-docs"), created);
        assert.equal(listProjects().length, 1);

        assert.throws(
            () => addProject({ slug: "heitor-docs", repo: repoPath }),
            /já existe/,
        );

        // Testa projeto editado manualmente com comentários inline, ~ no repo e sincronizar: false
        const customDir = projectDir("custom-proj");
        mkdirSync(customDir, { recursive: true });
        writeFileSync(
            join(customDir, "projeto.md"),
            [
                "---",
                "nome: Projeto Custom",
                "repo: ~/repos-fake/custom",
                "status: pausado          # ativo | pausado | arquivado",
                "ritmo: quinzenal         # comentário inline",
                "reuniao: quinta          # opcional",
                "sincronizar: false",
                "---",
                "",
            ].join("\n"),
            "utf-8",
        );

        const parsed = getProject("custom-proj");
        assert.ok(parsed !== null);
        assert.equal(parsed.repo, join(homedir(), "repos-fake/custom"));
        assert.equal(parsed.status, "pausado");
        assert.equal(parsed.ritmoDias, 14);
        assert.equal(parsed.reuniao, "quinta");
        assert.equal(parsed.sincronizar, false);
    });

    it("projectForPath casa subpastas, worktrees sob o repo, symlinks e escolhe o prefixo mais longo", () => {
        const monoRepo = join(tempRoot, "repos", "mono");
        const subPackage = join(monoRepo, "packages", "web");
        const deepDir = join(subPackage, "src", "components");
        const worktreeDir = join(monoRepo, ".worktrees", "feat-x");
        const siblingRepo = join(tempRoot, "repos", "mono-extra");
        const outsideDir = join(tempRoot, "outro");

        mkdirSync(deepDir, { recursive: true });
        mkdirSync(worktreeDir, { recursive: true });
        mkdirSync(siblingRepo, { recursive: true });
        mkdirSync(outsideDir, { recursive: true });

        const symlinkToDeep = join(tempRoot, "link-web");
        symlinkSync(deepDir, symlinkToDeep);

        addProject({ slug: "mono", repo: monoRepo });
        addProject({ slug: "mono-web", repo: subPackage });

        // Prefixo mais longo vence para subpasta do pacote
        assert.equal(projectForPath(deepDir)?.slug, "mono-web");
        assert.equal(projectForPath(symlinkToDeep)?.slug, "mono-web");

        // Subpasta/worktree sob mono casa com mono
        assert.equal(projectForPath(monoRepo)?.slug, "mono");
        assert.equal(projectForPath(worktreeDir)?.slug, "mono");

        // Pasta irmã com nome parecido NÃO casa por prefixo parcial
        assert.equal(projectForPath(siblingRepo), null);
        assert.equal(projectForPath(outsideDir), null);
    });

    /** Grava um `projeto.md` cru, sem passar pela validação de `addProject`. */
    function gravarProjetoCru(slug: string, campos: string[]): string {
        const dir = join(vaultDir, "projetos", slug);
        mkdirSync(dir, { recursive: true });
        const arquivo = join(dir, "projeto.md");
        writeFileSync(arquivo, ["---", ...campos, "---", ""].join("\n"), "utf-8");
        return arquivo;
    }

    /** Roda `fn` guardando o que ela escreve em stdout e em stderr. */
    function capturarSaidas<T>(fn: () => T): { valor: T; stdout: string; stderr: string } {
        const saidas = { stdout: "", stderr: "" };
        const originais = { stdout: process.stdout.write, stderr: process.stderr.write };
        for (const canal of ["stdout", "stderr"] as const) {
            process[canal].write = ((texto: string | Uint8Array) => {
                saidas[canal] += texto.toString();
                return true;
            }) as typeof process.stdout.write;
        }
        try {
            return { valor: fn(), ...saidas };
        } finally {
            process.stdout.write = originais.stdout;
            process.stderr.write = originais.stderr;
        }
    }

    it("listProjects pula o projeto com ritmo inválido, avisa só no stderr e devolve os outros", () => {
        gravarProjetoCru("bom", ["repo: /x/bom"]);
        const arquivoRuim = gravarProjetoCru("ruim", ["repo: /x/ruim", "ritmo: anual"]);

        const { valor, stdout, stderr } = capturarSaidas(() => listProjects());

        assert.deepEqual(valor.map((p) => p.slug), ["bom"]);
        assert.ok(stderr.includes(`[aviso] projeto "ruim" ignorado (${arquivoRuim})`), stderr);
        assert.match(stderr, /Ritmo inválido "anual"/);
        assert.equal(stdout, "", "stdout é o canal do MCP");
    });

    it("status inválido e repo ausente também são pulados; projetosInvalidos diz quais, sem avisar, e getProject ainda lança", () => {
        gravarProjetoCru("bom", ["repo: /x/bom"]);
        const arquivoStatus = gravarProjetoCru("status-ruim", ["repo: /x/a", "status: parado"]);
        const arquivoRepo = gravarProjetoCru("sem-repo", ["nome: Sem repo"]);

        const lista = capturarSaidas(() => listProjects());
        assert.deepEqual(lista.valor.map((p) => p.slug), ["bom"]);
        assert.ok(lista.stderr.includes(arquivoStatus), lista.stderr);
        assert.ok(lista.stderr.includes(arquivoRepo), lista.stderr);

        const invalidos = capturarSaidas(() => projetosInvalidos());
        assert.deepEqual(
            invalidos.valor.map(({ slug, arquivo }) => ({ slug, arquivo })),
            [
                { slug: "sem-repo", arquivo: arquivoRepo },
                { slug: "status-ruim", arquivo: arquivoStatus },
            ],
        );
        assert.match(invalidos.valor[0]?.motivo ?? "", /sem campo obrigatório "repo"/);
        assert.match(invalidos.valor[1]?.motivo ?? "", /Status inválido "parado"/);
        assert.equal(invalidos.stderr, "");

        // `null` significa "não existe", e isso seria falso aqui.
        assert.throws(() => getProject("status-ruim"), /Status inválido/);
    });

    it("writeEstado grava atomicamente e avisa no stderr quando excede ESTADO_MAX_LINHAS", () => {
        const repoPath = join(tempRoot, "repo-estado");
        mkdirSync(repoPath, { recursive: true });
        addProject({ slug: "proj-estado", repo: repoPath });

        const shortText = "# Estado\n\nTudo certo.\n";
        writeEstado("proj-estado", shortText);
        assert.equal(readEstado("proj-estado"), shortText);

        const warnings: string[] = [];
        const originalWrite = process.stderr.write.bind(process.stderr);
        process.stderr.write = ((chunk: string | Uint8Array) => {
            warnings.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf-8"));
            return true;
        }) as typeof process.stderr.write;

        try {
            const longText = Array.from({ length: ESTADO_MAX_LINHAS + 5 }, (_, i) => `linha ${i + 1}`).join("\n") + "\n";
            writeEstado("proj-estado", longText);
            assert.equal(readEstado("proj-estado"), longText);
        } finally {
            process.stderr.write = originalWrite;
        }

        assert.ok(
            warnings.some((w) => w.includes("estado.md") && w.includes(String(ESTADO_MAX_LINHAS))),
            `deveria avisar no stderr ao passar de ${ESTADO_MAX_LINHAS} linhas`,
        );
    });

    it("appendLog cria e acrescenta blocos formatados em projetos/<slug>/log/AAAA-MM-DD.md", () => {
        const repoPath = join(tempRoot, "repo-log");
        mkdirSync(repoPath, { recursive: true });
        addProject({ slug: "proj-log", repo: repoPath });

        const d1 = new Date(2026, 11, 2, 9, 5); // 2026-12-02 09:05 local
        const d2 = new Date(2026, 11, 2, 14, 30); // 2026-12-02 14:30 local

        const path1 = appendLog("proj-log", {
            titulo: "início da tarefa",
            corpo: "Implementei o módulo inicial.",
            quando: d1,
        });
        const path2 = appendLog("proj-log", {
            titulo: "revisão",
            corpo: "Ajustei casos de borda.\nTestes passando.",
            quando: d2,
        });

        assert.equal(path1, join(vaultDir, "projetos", "proj-log", "log", "2026-12-02.md"));
        assert.equal(path2, path1);

        const content = readFileSync(path1, "utf-8");
        assert.equal(
            content,
            [
                "## 09:05 · início da tarefa",
                "Implementei o módulo inicial.",
                "",
                "## 14:30 · revisão",
                "Ajustei casos de borda.",
                "Testes passando.",
                "",
                "",
            ].join("\n"),
        );

        // Arquivo pré-existente editado manualmente sem quebra de linha final nunca é truncado
        const manualPath = join(vaultDir, "projetos", "proj-log", "log", "2026-12-03.md");
        writeFileSync(manualPath, "anotação manual sem newline", "utf-8");
        appendLog("proj-log", {
            titulo: "após edição manual",
            corpo: "Conteúdo preservado.",
            quando: new Date(2026, 11, 3, 11, 15),
        });
        assert.equal(
            readFileSync(manualPath, "utf-8"),
            "anotação manual sem newline\n\n## 11:15 · após edição manual\nConteúdo preservado.\n\n",
        );
    });

    it("appendLog preserva todas as entradas sob chamadas concorrentes no primeiro log do dia", async () => {
        const repoPath = join(tempRoot, "repo-concorrente");
        mkdirSync(repoPath, { recursive: true });
        addProject({ slug: "proj-concorrente", repo: repoPath });

        const logModulePath = resolve(import.meta.dirname, "../src/vault/log.ts");
        const workers = 8;
        const script = [
            `import { appendLog } from ${JSON.stringify(logModulePath)};`,
            "const id = process.env.WORKER_IDX;",
            "appendLog('proj-concorrente', {",
            "  titulo: `entrada-${id}`,",
            "  corpo: `corpo único do worker ${id}`,",
            "  quando: new Date(2026, 11, 2, 10, 0),",
            "});",
        ].join("\n");

        const runWorker = (idx: number) =>
            new Promise<{ code: number | null; stderr: string }>((resolvePromise, reject) => {
                const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], {
                    env: { ...process.env, BRAIN_HOME: vaultDir, WORKER_IDX: String(idx) },
                    stdio: ["ignore", "pipe", "pipe"],
                });
                let stderr = "";
                child.stderr.on("data", (chunk: Buffer) => {
                    stderr += chunk.toString("utf-8");
                });
                child.on("error", reject);
                child.on("close", (code) => resolvePromise({ code, stderr }));
            });

        const results = await Promise.all(Array.from({ length: workers }, (_, i) => runWorker(i)));
        for (const res of results) {
            assert.equal(res.code, 0, `worker falhou: ${res.stderr}`);
        }

        const logPath = join(vaultDir, "projetos", "proj-concorrente", "log", "2026-12-02.md");
        const content = readFileSync(logPath, "utf-8");
        const headers = content.match(/^## 10:00 · entrada-\d+$/gm) ?? [];
        assert.equal(headers.length, workers, `esperava ${workers} blocos, obteve ${headers.length}:\n${content}`);

        for (let i = 0; i < workers; i++) {
            assert.ok(
                content.includes(`## 10:00 · entrada-${i}\ncorpo único do worker ${i}\n`),
                `entrada-${i} ausente ou corrompida:\n${content}`,
            );
        }
    });

    it("commitVault devolve false sem mudanças, ignora .brain/ e não inclui trailer de co-autor", () => {
        ensureVaultRepo();
        assert.equal(commitVault("vault: commit inicial"), true);
        assert.equal(commitVault("vault: nada mudou"), false);

        // Arquivo dentro de .brain/ deve ser ignorado pelo git
        mkdirSync(internalDir(), { recursive: true });
        writeFileSync(join(internalDir(), "saude.json"), '{"ok":true}\n', "utf-8");
        assert.equal(commitVault("vault: deve ignorar .brain"), false);

        // Alteração real gera commit limpo
        writeFileSync(join(vaultDir, "nota.md"), "olá\n", "utf-8");
        assert.equal(commitVault("nota: adiciona teste"), true);
        assert.equal(commitVault("nota: repetido"), false);

        const logText = execFileSync("git", ["log", "--format=%s%n%b"], {
            cwd: vaultDir,
            encoding: "utf-8",
        });
        assert.match(logText, /nota: adiciona teste/);
        assert.doesNotMatch(logText, /Co-Authored-By/i);
    });
});
