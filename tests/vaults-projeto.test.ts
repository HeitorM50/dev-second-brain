import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

import { EMBEDDING_MODEL } from "../src/embed.js";
import { saveNote } from "../src/notes.js";
import { initVault } from "../src/vault/init.js";
import { projectDir } from "../src/vault/paths.js";
import { addProject, getProject } from "../src/vault/projects.js";
import { listVaultFiles, loadVaultConfig } from "../src/vaults.js";

const REPO_ROOT = resolve(import.meta.dirname, "..");
const VAULTS_DATA_DIR = join(REPO_ROOT, "data", "vaults");

function readBody(req: import("node:http").IncomingMessage): Promise<string> {
    return new Promise((resolvePromise, reject) => {
        let data = "";
        req.on("data", (chunk: Buffer) => {
            data += chunk.toString("utf-8");
        });
        req.on("end", () => resolvePromise(data));
        req.on("error", reject);
    });
}

async function startOllamaStub(): Promise<{ server: Server; url: string }> {
    const server = createServer(async (req, res) => {
        if (req.url === "/api/tags") {
            res.statusCode = 200;
            res.setHeader("Content-Type", "application/json");
            res.end(JSON.stringify({ models: [{ name: `${EMBEDDING_MODEL}:latest` }] }));
            return;
        }
        if (req.url === "/api/embeddings") {
            const raw = await readBody(req);
            const parsed = JSON.parse(raw) as { prompt?: string };
            const prompt = parsed.prompt ?? "";
            // Vetor determinístico simples baseado no texto para testes de busca.
            const vector = [
                prompt.toLowerCase().includes("postgres") ? 0.9 : 0.1,
                prompt.toLowerCase().includes("redis") ? 0.9 : 0.1,
                prompt.length % 10 === 0 ? 0.5 : 0.3,
            ];
            res.statusCode = 200;
            res.setHeader("Content-Type", "application/json");
            res.end(JSON.stringify({ embedding: vector }));
            return;
        }
        res.statusCode = 404;
        res.end("{}");
    });

    await new Promise<void>((resolvePromise) => {
        server.listen(0, "127.0.0.1", () => resolvePromise());
    });
    const addr = server.address();
    assert.ok(addr !== null && typeof addr === "object");
    return { server, url: `http://127.0.0.1:${addr.port}` };
}

async function closeServer(server: Server): Promise<void> {
    server.closeAllConnections();
    await new Promise<void>((resolvePromise, reject) => {
        server.close((err) => (err ? reject(err) : resolvePromise()));
    });
}

function extractText(result: unknown): string {
    if (typeof result !== "object" || result === null || !("content" in result)) {
        return "";
    }
    const content = result.content;
    if (!Array.isArray(content)) {
        return "";
    }
    return content
        .map((item) => {
            if (typeof item === "object" && item !== null && "text" in item && typeof item.text === "string") {
                return item.text;
            }
            return "";
        })
        .join("\n");
}

describe("vaults por projeto, exclusão de log/ e ferramentas MCP", () => {
    let tempRoot: string;
    let vaultDir: string;
    let prevBrainHome: string | undefined;
    const createdIndexFiles: string[] = [];

    beforeEach(() => {
        prevBrainHome = process.env["BRAIN_HOME"];
        tempRoot = mkdtempSync(join(tmpdir(), "brain-vaults-proj-"));
        vaultDir = join(tempRoot, "vault");
        process.env["BRAIN_HOME"] = vaultDir;
    });

    afterEach(() => {
        if (prevBrainHome === undefined) {
            delete process.env["BRAIN_HOME"];
        } else {
            process.env["BRAIN_HOME"] = prevBrainHome;
        }
        for (const indexFile of createdIndexFiles.splice(0)) {
            rmSync(indexFile, { force: true });
        }
        rmSync(tempRoot, { recursive: true, force: true });
    });

    it("Project lê e grava campo opcional fontes com expansão de ~", () => {
        const repoPath = join(tempRoot, "repo-alpha");
        const docsPath = join(repoPath, "docs");
        mkdirSync(docsPath, { recursive: true });

        const created = addProject({
            slug: "alpha",
            repo: repoPath,
            fontes: [docsPath, "~/pasta-extra-ficticia"],
        });

        assert.deepEqual(created.fontes, [docsPath, join(homedir(), "pasta-extra-ficticia")]);
        const reloaded = getProject("alpha");
        assert.deepEqual(reloaded, created);

        // Projeto sem fontes continua sem a propriedade (compatível com o existente)
        const minimal = addProject({ slug: "minimal", repo: repoPath });
        assert.equal(minimal.fontes, undefined);
        assert.deepEqual(getProject("minimal"), minimal);
    });

    it("loadVaultConfig devolve união de projetos + vaults.json e projeto do vault central vence em conflito", () => {
        // Sem projetos no BRAIN_HOME: igual ao vaults.json
        const baseline = loadVaultConfig();
        assert.ok(baseline["taskflow"] !== undefined);
        assert.ok(baseline["dev-second-brain"] !== undefined);
        assert.equal(baseline["dev-second-brain"]?.writeTo, "notes/dev-second-brain");

        // Registra um projeto novo e um com mesmo nome de vaults.json
        const extraDocs = join(tempRoot, "docs-dsb");
        const repoCustom = join(tempRoot, "repo-custom");
        mkdirSync(extraDocs, { recursive: true });
        mkdirSync(repoCustom, { recursive: true });

        addProject({
            slug: "dev-second-brain",
            repo: join(tempRoot, "repo-dsb"),
            fontes: [extraDocs],
        });
        addProject({
            slug: "custom-proj",
            repo: repoCustom,
        });

        const merged = loadVaultConfig();

        // Vaults de vaults.json preservados
        assert.ok(merged["taskflow"] !== undefined);
        assert.equal(merged["taskflow"]?.writeTo, "notes/taskflow");

        // Conflito de nome: projeto do vault central vence
        const dsb = merged["dev-second-brain"];
        assert.ok(dsb !== undefined);
        assert.deepEqual(dsb.sources, [projectDir("dev-second-brain"), extraDocs]);
        assert.equal(dsb.writeTo, join(projectDir("dev-second-brain"), "decisoes"));
        assert.ok(dsb.exclude?.includes("log/"));
        assert.ok(dsb.exclude?.includes(".brain/"));

        // Novo projeto incluído
        const custom = merged["custom-proj"];
        assert.ok(custom !== undefined);
        assert.deepEqual(custom.sources, [projectDir("custom-proj")]);
        assert.equal(custom.writeTo, join(projectDir("custom-proj"), "decisoes"));
    });

    it("projeto central inválido não volta a valer pela entrada de mesmo nome do vaults.json", () => {
        const dir = projectDir("dev-second-brain");
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, "projeto.md"), "---\nrepo: /x/dsb\nritmo: anual\n---\n", "utf-8");

        const config = loadVaultConfig();

        // Se voltasse, save_note gravaria em notes/dev-second-brain, dentro deste repositório.
        assert.equal(config["dev-second-brain"], undefined);
        assert.equal(config["taskflow"]?.writeTo, "notes/taskflow");
    });

    it("MCP list_vaults responde com os projetos bons mesmo com um projeto.md inválido", async () => {
        initVault();
        addProject({ slug: "projeto-bom", repo: join(tempRoot, "repo-bom") });
        const dirRuim = projectDir("projeto-ruim");
        mkdirSync(dirRuim, { recursive: true });
        writeFileSync(join(dirRuim, "projeto.md"), "---\nrepo: /x/ruim\nritmo: anual\n---\n", "utf-8");

        const stub = await startOllamaStub();
        const transport = new StdioClientTransport({
            command: process.execPath,
            args: ["--import", "tsx", join(REPO_ROOT, "src", "mcp-server.ts")],
            env: { ...process.env, BRAIN_HOME: vaultDir, OLLAMA_HOST: stub.url },
            stderr: "pipe",
        });
        const client = new Client({ name: "test-client", version: "1.0.0" });

        try {
            await client.connect(transport);
            const res = await client.callTool({ name: "list_vaults", arguments: {} });
            assert.notEqual(res.isError, true, extractText(res));
            assert.match(extractText(res), /projeto-bom/);
            assert.doesNotMatch(extractText(res), /projeto-ruim/);
        } finally {
            await client.close();
            await closeServer(stub.server);
        }
    });

    it("listVaultFiles exclui log/ e .brain/ sem bloquear arquivos cujo nome contém 'log'", () => {
        const extraDocs = join(tempRoot, "docs-extra");
        mkdirSync(extraDocs, { recursive: true });
        writeFileSync(join(extraDocs, "guia.md"), "# Guia\nConteúdo.\n", "utf-8");

        addProject({
            slug: "proj-filtro",
            repo: join(tempRoot, "repo-filtro"),
            fontes: [extraDocs],
        });

        const dir = projectDir("proj-filtro");
        mkdirSync(join(dir, "log"), { recursive: true });
        mkdirSync(join(dir, ".brain"), { recursive: true });
        mkdirSync(join(dir, "decisoes"), { recursive: true });

        writeFileSync(join(dir, "log", "2026-12-02.md"), "## 10:00 · rascunho\n", "utf-8");
        writeFileSync(join(dir, ".brain", "interno.md"), "interno\n", "utf-8");
        writeFileSync(join(dir, "decisoes", "decisao-tecnologia.md"), "# Tecnologia\n", "utf-8");
        writeFileSync(join(dir, "decisoes", "decisao-log-automatico.md"), "# Log automático\n", "utf-8");

        const config = loadVaultConfig()["proj-filtro"];
        assert.ok(config !== undefined);

        const files = listVaultFiles("proj-filtro", config);
        const labels = files.map((f) => f.label);

        assert.ok(labels.includes("decisoes/decisao-tecnologia.md"), `faltou tecnologia: ${labels.join(", ")}`);
        assert.ok(
            labels.includes("decisoes/decisao-log-automatico.md"),
            `arquivo com 'log' no nome não pode ser excluído: ${labels.join(", ")}`,
        );
        assert.ok(labels.includes("estado.md"));
        assert.ok(labels.includes("projeto.md"));
        assert.ok(labels.includes("guia.md"));
        assert.ok(!labels.some((label) => label.startsWith("log/") || label === "log"));
        assert.ok(!labels.some((label) => label.includes(".brain")));
    });

    it("saveNote em projeto grava em projetos/<slug>/decisoes/ e faz commitVault sem co-autor", () => {
        initVault();
        addProject({ slug: "proj-notas", repo: join(tempRoot, "repo-notas") });

        const config = loadVaultConfig()["proj-notas"];
        assert.ok(config !== undefined);

        const saved = saveNote(
            "proj-notas",
            config,
            "Decisão: usar PostgreSQL",
            "## O que ficou decidido\nPostgreSQL para consistência transacional.",
        );

        assert.ok(!("error" in saved), `saveNote falhou: ${"error" in saved ? saved.error : ""}`);
        assert.equal(
            saved.path,
            join(projectDir("proj-notas"), "decisoes", "decisao-usar-postgresql.md"),
        );
        assert.equal(existsSync(saved.path), true);

        const body = readFileSync(saved.path, "utf-8");
        assert.match(body, /projeto: proj-notas/);
        assert.match(body, /PostgreSQL/);

        const gitLog = execFileSync("git", ["log", "--format=%s%n%b"], {
            cwd: vaultDir,
            encoding: "utf-8",
        });
        assert.match(gitLog, /decisao\(proj-notas\): Decisão: usar PostgreSQL/);
        assert.doesNotMatch(gitLog, /Co-Authored-By/i);
    });

    it("MCP add_vault, list_vaults, save_note e review_decisions operam sobre projeto no vault central sem tocar CLAUDE.md", async () => {
        initVault();

        const stub = await startOllamaStub();
        const slug = `test-mcp-${process.pid}-${Date.now().toString(36)}`;
        createdIndexFiles.push(join(VAULTS_DATA_DIR, `${slug}.json`));

        const repoPath = join(tempRoot, "repo-mcp");
        const docsPath = join(repoPath, "docs");
        mkdirSync(docsPath, { recursive: true });
        writeFileSync(
            join(docsPath, "arquitetura.md"),
            "# Arquitetura\n\nUsamos Redis para cache de sessões em memória.\n",
            "utf-8",
        );

        const transport = new StdioClientTransport({
            command: process.execPath,
            args: ["--import", "tsx", join(REPO_ROOT, "src", "mcp-server.ts")],
            env: {
                ...process.env,
                BRAIN_HOME: vaultDir,
                OLLAMA_HOST: stub.url,
            },
            stderr: "pipe",
        });

        const client = new Client({ name: "test-client", version: "1.0.0" });

        try {
            await client.connect(transport);

            // 1) add_vault registra projeto no vault central e não cria CLAUDE.md
            const addRes = await client.callTool({
                name: "add_vault",
                arguments: {
                    name: slug,
                    repo: repoPath,
                    fontes: [docsPath],
                    nome: "Projeto MCP Teste",
                },
            });
            assert.notEqual(addRes.isError, true, extractText(addRes));
            assert.match(extractText(addRes), /registrado no vault central/);
            assert.equal(existsSync(join(repoPath, "CLAUDE.md")), false, "não deve criar CLAUDE.md no repo");

            const project = getProject(slug);
            assert.ok(project !== null);
            assert.equal(project.nome, "Projeto MCP Teste");
            assert.equal(project.repo, repoPath);
            assert.deepEqual(project.fontes, [docsPath]);

            // 2) list_vaults inclui o projeto recém-registrado
            const listRes = await client.callTool({ name: "list_vaults", arguments: {} });
            assert.notEqual(listRes.isError, true);
            assert.ok(extractText(listRes).includes(slug));

            // 3) save_note grava em projetos/<slug>/decisoes/ e faz commitVault
            const saveRes = await client.callTool({
                name: "save_note",
                arguments: {
                    vault: slug,
                    title: "Escolha do banco PostgreSQL",
                    content: "Decidimos usar PostgreSQL pela consistência transacional.",
                },
            });
            assert.notEqual(saveRes.isError, true, extractText(saveRes));
            assert.match(extractText(saveRes), new RegExp(`projetos/${slug}/decisoes/`));
            assert.equal(
                existsSync(join(projectDir(slug), "decisoes", "escolha-do-banco-postgresql.md")),
                true,
            );

            // 4) review_decisions consulta o projeto sem erro
            const reviewRes = await client.callTool({
                name: "review_decisions",
                arguments: {
                    vault: slug,
                    decisions: ["usar PostgreSQL para consistência transacional"],
                },
            });
            assert.notEqual(reviewRes.isError, true, extractText(reviewRes));
            assert.match(extractText(reviewRes), /escolha-do-banco-postgresql\.md/);

            // 5) Confirma commits no vault central sem co-autor
            const gitLog = execFileSync("git", ["log", "--format=%s%n%b"], {
                cwd: vaultDir,
                encoding: "utf-8",
            });
            assert.match(gitLog, new RegExp(`projeto: adiciona ${slug}`));
            assert.match(gitLog, new RegExp(`decisao\\(${slug}\\): Escolha do banco PostgreSQL`));
            assert.doesNotMatch(gitLog, /Co-Authored-By/i);

            // 6) add_vault rejeita repo inexistente, repo que é arquivo e fontes inválidas sem criar nada
            const commitCountBefore = execFileSync("git", ["rev-list", "--count", "HEAD"], {
                cwd: vaultDir,
                encoding: "utf-8",
            }).trim();

            const missingRepoRes = await client.callTool({
                name: "add_vault",
                arguments: {
                    name: "proj-repo-inexistente",
                    repo: join(tempRoot, "nao-existe"),
                },
            });
            assert.equal(missingRepoRes.isError, true);
            assert.match(extractText(missingRepoRes), /Repositório não encontrado/);
            assert.equal(getProject("proj-repo-inexistente"), null);

            const fileAsRepo = join(tempRoot, "arquivo-qualquer.txt");
            writeFileSync(fileAsRepo, "não sou diretório\n", "utf-8");
            const fileRepoRes = await client.callTool({
                name: "add_vault",
                arguments: {
                    name: "proj-repo-arquivo",
                    repo: fileAsRepo,
                },
            });
            assert.equal(fileRepoRes.isError, true);
            assert.match(extractText(fileRepoRes), /não é um diretório/);
            assert.equal(getProject("proj-repo-arquivo"), null);

            const missingFonteRes = await client.callTool({
                name: "add_vault",
                arguments: {
                    name: "proj-fonte-inexistente",
                    repo: repoPath,
                    fontes: [join(tempRoot, "docs-que-nao-existem")],
                },
            });
            assert.equal(missingFonteRes.isError, true);
            assert.match(extractText(missingFonteRes), /não encontrada/i);
            assert.equal(getProject("proj-fonte-inexistente"), null);

            const fileFonteRes = await client.callTool({
                name: "add_vault",
                arguments: {
                    name: "proj-fonte-arquivo",
                    repo: repoPath,
                    fontes: [fileAsRepo],
                },
            });
            assert.equal(fileFonteRes.isError, true);
            assert.match(extractText(fileFonteRes), /não são diretórios/i);
            assert.equal(getProject("proj-fonte-arquivo"), null);

            const commitCountAfter = execFileSync("git", ["rev-list", "--count", "HEAD"], {
                cwd: vaultDir,
                encoding: "utf-8",
            }).trim();
            assert.equal(commitCountAfter, commitCountBefore);
        } finally {
            await client.close();
            await closeServer(stub.server);
        }
    });
});
