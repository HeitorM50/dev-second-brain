import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";

import { initVault } from "../src/vault/init.js";
import { appendLog } from "../src/vault/log.js";
import { addProject } from "../src/vault/projects.js";

const REPO_ROOT = resolve(import.meta.dirname, "..");
const BIN_BRAIN = join(REPO_ROOT, "bin", "brain");
const SLUG = "revisao-fluxo";

type Resultado = { status: number | null; stdout: string; stderr: string };

describe("brain revisar — fluxo propor → aplicar", () => {
    let tempRoot: string;
    let vaultDir: string;
    let repoDir: string;
    let prevBrainHome: string | undefined;
    let env: NodeJS.ProcessEnv;

    function brain(args: string[], input?: string): Resultado {
        const r = spawnSync(BIN_BRAIN, args, { cwd: REPO_ROOT, env, input, encoding: "utf-8" });
        return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
    }

    function propor(itens: unknown[], slug: string = SLUG): Resultado {
        return brain(["revisar", "propor", slug], JSON.stringify(itens));
    }

    function pendente(): string {
        return readFileSync(join(vaultDir, "revisao-pendente.md"), "utf-8");
    }

    function ids(): string[] {
        return [...pendente().matchAll(/<!-- id:(\S+) -->/g)].map((m) => m[1] as string);
    }

    function notas(pasta: string): string[] {
        const dir = join(vaultDir, "projetos", SLUG, pasta);
        return existsSync(dir) ? readdirSync(dir).sort() : [];
    }

    function gitLog(): string {
        return execFileSync("git", ["log", "--format=%s"], { cwd: vaultDir, encoding: "utf-8" });
    }

    beforeEach(() => {
        prevBrainHome = process.env["BRAIN_HOME"];
        tempRoot = mkdtempSync(join(tmpdir(), "brain-revisao-"));
        vaultDir = join(tempRoot, "vault");
        repoDir = join(tempRoot, "repo");
        mkdirSync(repoDir, { recursive: true });
        process.env["BRAIN_HOME"] = vaultDir;
        env = {
            ...process.env,
            BRAIN_HOME: vaultDir,
            OLLAMA_HOST: "http://127.0.0.1:1",
            OLLAMA_TIMEOUT_MS: "500",
        };
        initVault();
        addProject({ slug: SLUG, repo: repoDir });
    });

    afterEach(() => {
        if (prevBrainHome === undefined) {
            delete process.env["BRAIN_HOME"];
        } else {
            process.env["BRAIN_HOME"] = prevBrainHome;
        }
        rmSync(tempRoot, { recursive: true, force: true });
    });

    describe("tem-novidade e cursor", () => {
        it("sem log sai 1; com log sai 0 e lista o slug; depois do propor sai 1; entrada nova volta a 0", () => {
            assert.equal(brain(["revisar", "tem-novidade"]).status, 1);

            appendLog(SLUG, { titulo: "primeira", corpo: "corpo", quando: new Date(2026, 11, 1, 10, 0) });
            const antes = brain(["revisar", "tem-novidade"]);
            assert.equal(antes.status, 0);
            assert.match(antes.stdout, new RegExp(`^${SLUG}$`, "m"));

            assert.equal(brain(["revisar", "contexto", SLUG]).status, 0);
            assert.equal(propor([]).status, 0);
            assert.equal(brain(["revisar", "tem-novidade"]).status, 1, "o cursor avançou");

            appendLog(SLUG, { titulo: "segunda", corpo: "corpo", quando: new Date(2026, 11, 1, 10, 0) });
            assert.equal(brain(["revisar", "tem-novidade"]).status, 0, "entrada nova no mesmo minuto também conta");

            const cursor = JSON.parse(readFileSync(join(vaultDir, ".brain", "revisao.json"), "utf-8")) as Record<string, unknown>;
            assert.ok(SLUG in cursor);
        });

        it("ignora projetos arquivados", () => {
            writeFileSync(
                join(vaultDir, "projetos", SLUG, "projeto.md"),
                `---\nnome: x\nrepo: ${repoDir}\nstatus: arquivado\nritmo: semanal\n---\n`,
                "utf-8",
            );
            appendLog(SLUG, { titulo: "x", corpo: "y" });
            assert.equal(brain(["revisar", "tem-novidade"]).status, 1);
        });
    });

    describe("cursor: visto, avanço e invariantes", () => {
        function cursorGravado(): { dia: string; entradas: number; visto?: unknown } {
            const todo = JSON.parse(readFileSync(join(vaultDir, ".brain", "revisao.json"), "utf-8")) as Record<string, { dia: string; entradas: number; visto?: unknown }>;
            return todo[SLUG] as { dia: string; entradas: number; visto?: unknown };
        }

        it("contexto → log novo → propor → tem-novidade: a entrada nova continua pendente e o visto é consumido", () => {
            appendLog(SLUG, { titulo: "E1", corpo: "UM", quando: new Date(2026, 11, 1, 9, 0) });
            assert.equal(brain(["revisar", "contexto", SLUG]).status, 0);
            appendLog(SLUG, { titulo: "E2", corpo: "DOIS", quando: new Date(2026, 11, 1, 9, 5) });

            assert.equal(propor([]).status, 0);

            assert.equal(cursorGravado().visto, undefined, "o visto foi consumido pelo propor");
            assert.equal(cursorGravado().entradas, 1, "o cursor parou em E1");
            assert.equal(brain(["revisar", "tem-novidade"]).status, 0, "E2 ainda não foi vista por ninguém");

            // O ciclo seguinte (contexto → propor) vê só E2 e fecha o ciclo.
            const ctx = brain(["revisar", "contexto", SLUG]);
            assert.match(ctx.stdout, /DOIS/);
            assert.doesNotMatch(ctx.stdout, /UM/);
            assert.equal(propor([]).status, 0);
            assert.equal(brain(["revisar", "tem-novidade"]).status, 1, "agora tudo foi visto");
            assert.equal(cursorGravado().entradas, 2);
        });

        it("propor sem contexto não avança o cursor: não marca como revisto o que ninguém viu", () => {
            appendLog(SLUG, { titulo: "E1", corpo: "UM", quando: new Date(2026, 11, 1, 9, 0) });
            assert.equal(propor([]).status, 0);
            assert.equal(brain(["revisar", "tem-novidade"]).status, 0);

            // Nem repetindo: um visto consumido não volta a valer.
            assert.equal(brain(["revisar", "contexto", SLUG]).status, 0);
            appendLog(SLUG, { titulo: "E2", corpo: "DOIS", quando: new Date(2026, 11, 1, 9, 5) });
            assert.equal(propor([]).status, 0);
            assert.equal(propor([]).status, 0);
            assert.equal(cursorGravado().entradas, 1);
            assert.equal(brain(["revisar", "tem-novidade"]).status, 0);
        });

        it("o cursor nunca regride, mesmo com um visto mais antigo que ele", () => {
            appendLog(SLUG, { titulo: "E1", corpo: "UM", quando: new Date(2026, 11, 1, 9, 0) });
            appendLog(SLUG, { titulo: "E2", corpo: "DOIS", quando: new Date(2026, 11, 1, 9, 5) });
            mkdirSync(join(vaultDir, ".brain"), { recursive: true });
            writeFileSync(
                join(vaultDir, ".brain", "revisao.json"),
                JSON.stringify({ [SLUG]: { dia: "2026-12-01", entradas: 2, visto: { dia: "2026-12-01", entradas: 1 } } }),
                "utf-8",
            );

            assert.equal(propor([]).status, 0);

            assert.deepEqual(cursorGravado(), { dia: "2026-12-01", entradas: 2 });
            assert.equal(brain(["revisar", "tem-novidade"]).status, 1);
        });

        it("visto de um dia anterior ao cursor também não faz o cursor voltar", () => {
            appendLog(SLUG, { titulo: "E1", corpo: "UM", quando: new Date(2026, 10, 30, 9, 0) });
            appendLog(SLUG, { titulo: "E2", corpo: "DOIS", quando: new Date(2026, 11, 1, 9, 0) });
            writeFileSync(
                join(vaultDir, ".brain", "revisao.json"),
                JSON.stringify({ [SLUG]: { dia: "2026-12-01", entradas: 1, visto: { dia: "2026-11-30", entradas: 1 } } }),
                "utf-8",
            );

            assert.equal(propor([]).status, 0);
            assert.deepEqual(cursorGravado(), { dia: "2026-12-01", entradas: 1 });
        });
    });

    describe("contexto", () => {
        it("imprime o log novo, os títulos das notas existentes e o estado — e só o log depois do cursor", () => {
            mkdirSync(join(vaultDir, "projetos", SLUG, "decisoes"), { recursive: true });
            mkdirSync(join(vaultDir, "projetos", SLUG, "aprendizados"), { recursive: true });
            writeFileSync(join(vaultDir, "projetos", SLUG, "decisoes", "usar-redis.md"), "---\ndata: 2026-11-01\n---\n\n# Usar Redis no cache\n\ncorpo\n", "utf-8");
            writeFileSync(join(vaultDir, "projetos", SLUG, "aprendizados", "bm25.md"), "# BM25 ajuda em termos raros\n", "utf-8");
            writeFileSync(join(vaultDir, "projetos", SLUG, "estado.md"), "# Estado\n\n## Onde parei\n- testando revisão\n", "utf-8");

            appendLog(SLUG, { titulo: "log velho", corpo: "VELHO", quando: new Date(2026, 11, 1, 9, 0) });
            assert.equal(brain(["revisar", "contexto", SLUG]).status, 0);
            assert.equal(propor([]).status, 0);
            appendLog(SLUG, { titulo: "log novo", corpo: "NOVIDADE-AQUI", quando: new Date(2026, 11, 1, 11, 0) });

            const r = brain(["revisar", "contexto", SLUG]);
            assert.equal(r.status, 0);
            assert.match(r.stdout, /NOVIDADE-AQUI/);
            assert.doesNotMatch(r.stdout, /VELHO/);
            assert.match(r.stdout, /Usar Redis no cache/);
            assert.match(r.stdout, /BM25 ajuda em termos raros/);
            assert.match(r.stdout, /testando revisão/);
        });

        it("entrada escrita entre o contexto e o propor não é engolida pelo cursor", () => {
            appendLog(SLUG, { titulo: "a", corpo: "AAA", quando: new Date(2026, 11, 1, 9, 0) });
            assert.equal(brain(["revisar", "contexto", SLUG]).status, 0);
            appendLog(SLUG, { titulo: "b", corpo: "BBB", quando: new Date(2026, 11, 1, 9, 5) });

            assert.equal(propor([]).status, 0);

            const r = brain(["revisar", "contexto", SLUG]);
            assert.match(r.stdout, /BBB/, "a entrada B não foi vista pelo agente");
            assert.doesNotMatch(r.stdout, /AAA/);
        });
    });

    describe("propor", () => {
        it("gera linhas no formato que o hook de início de sessão lê", () => {
            const r = propor([
                { tipo: "decisao", titulo: "Usar Redis no cache", conteudo: "Cache de sessão em Redis.", porque: "TTL nativo e latência baixa" },
                { tipo: "aprendizado", titulo: "BM25 ajuda em termos raros", conteudo: "Termos raros pesam no BM25." },
            ]);
            assert.equal(r.status, 0, r.stderr);

            const texto = pendente();
            assert.match(texto, new RegExp(`^## ${SLUG}$`, "m"));
            assert.match(texto, /^- \[ \] decisão: Usar Redis no cache — TTL nativo e latência baixa <!-- id:[0-9a-f]{8} -->$/m);
            assert.match(texto, /^- \[ \] aprendizado: BM25 ajuda em termos raros — .+ <!-- id:[0-9a-f]{8} -->$/m);

            for (const id of ids()) {
                assert.ok(existsSync(join(vaultDir, ".brain", "propostas", `${id}.json`)));
            }

            const payload = JSON.stringify({ session_id: "s", transcript_path: "/dev/null", cwd: repoDir, hook_event_name: "SessionStart" });
            const hook = brain(["hook", "session-start"], payload);
            const contexto = (JSON.parse(hook.stdout) as { hookSpecificOutput: { additionalContext: string } }).hookSpecificOutput.additionalContext;
            assert.match(contexto, /Propostas pendentes de revisão/);
            assert.match(contexto, /decisão: Usar Redis no cache/);
            assert.match(contexto, /aprendizado: BM25 ajuda em termos raros/);
        });

        it("é idempotente: a mesma proposta duas vezes não duplica a linha (id estável)", () => {
            const item = { tipo: "decisao", titulo: "Usar Redis no cache", conteudo: "x", porque: "y" };
            assert.equal(propor([item]).status, 0);
            const primeiro = ids();
            assert.equal(propor([item]).status, 0);
            assert.deepEqual(ids(), primeiro);
        });

        it("acrescenta na seção do projeto sem tocar nas outras", () => {
            writeFileSync(
                join(vaultDir, "revisao-pendente.md"),
                "# Revisão pendente\n\n## outro\n- [ ] decisão: de outro projeto <!-- id:aaaaaaaa -->\n\n",
                "utf-8",
            );
            assert.equal(propor([{ tipo: "decisao", titulo: "Nova", conteudo: "c", porque: "p" }]).status, 0);
            const texto = pendente();
            assert.match(texto, /## outro\n- \[ \] decisão: de outro projeto <!-- id:aaaaaaaa -->/);
            assert.match(texto, new RegExp(`## ${SLUG}\\n- \\[ \\] decisão: Nova`));
        });

        it("rejeita JSON inválido e tipo desconhecido sem alterar nada", () => {
            assert.equal(brain(["revisar", "propor", SLUG], "não é json").status, 1);
            assert.equal(propor([{ tipo: "outra", titulo: "x", conteudo: "y" }]).status, 1);
            assert.doesNotMatch(pendente(), /<!-- id:/);
        });

        it("atualiza a seção revisao do painel e faz commit no vault", () => {
            assert.equal(propor([
                { tipo: "decisao", titulo: "Um", conteudo: "c", porque: "p" },
                { tipo: "aprendizado", titulo: "Dois", conteudo: "c", porque: "p" },
            ]).status, 0);
            const painel = readFileSync(join(vaultDir, "Início.md"), "utf-8");
            assert.match(painel, /<!-- brain:revisao:inicio -->[\s\S]*2 propostas esperando revisão[\s\S]*\[\[revisao-pendente\]\][\s\S]*<!-- brain:revisao:fim -->/);
            assert.match(gitLog(), /revisao/);
            assert.equal(execFileSync("git", ["status", "--porcelain"], { cwd: vaultDir, encoding: "utf-8" }).trim(), "");
        });
    });

    describe("aplicar", () => {
        function proporTres(): void {
            assert.equal(propor([
                { tipo: "decisao", titulo: "Usar Redis no cache", conteudo: "Cache de sessão em Redis.", porque: "TTL nativo" },
                { tipo: "aprendizado", titulo: "BM25 ajuda em termos raros", conteudo: "Termos raros pesam no BM25.", porque: "visto no eval" },
                { tipo: "decisao", titulo: "Trocar fila por cron", conteudo: "Cron basta.", porque: "menos peças" },
            ]).status, 0);
        }

        function marcar(titulo: string, marca: string): void {
            const linhas = pendente().split("\n").map((l) => (l.includes(titulo) ? l.replace("- [ ]", `- [${marca}]`) : l));
            writeFileSync(join(vaultDir, "revisao-pendente.md"), linhas.join("\n"), "utf-8");
        }

        it("[x] grava a nota, [-] descarta e a linha intacta continua; o resto do arquivo é preservado", () => {
            proporTres();
            marcar("Usar Redis no cache", "x");
            marcar("BM25 ajuda em termos raros", "x");
            marcar("Trocar fila por cron", "-");
            writeFileSync(
                join(vaultDir, "revisao-pendente.md"),
                `${pendente()}\n## sem-id\n- [x] linha sem id fica como está\n`,
                "utf-8",
            );
            // uma proposta nova, intacta
            assert.equal(propor([{ tipo: "decisao", titulo: "Ainda não decidi", conteudo: "c", porque: "p" }]).status, 0);

            const r = brain(["revisar", "aplicar"]);
            assert.equal(r.status, 0, r.stderr);

            assert.equal(notas("decisoes").length, 1);
            const decisao = readFileSync(join(vaultDir, "projetos", SLUG, "decisoes", notas("decisoes")[0] as string), "utf-8");
            assert.match(decisao, /# Usar Redis no cache/);
            assert.match(decisao, /Cache de sessão em Redis\./);
            assert.match(decisao, /TTL nativo/);

            const texto = pendente();
            assert.doesNotMatch(texto, /Usar Redis no cache/);
            assert.doesNotMatch(texto, /BM25 ajuda/);
            assert.doesNotMatch(texto, /Trocar fila por cron/);
            assert.match(texto, /- \[ \] decisão: Ainda não decidi/);
            assert.match(texto, /## sem-id\n- \[x\] linha sem id fica como está/);
            assert.match(texto, /^# Revisão pendente/);

            // propostas processadas somem de .brain/propostas; a pendente permanece
            assert.equal(readdirSync(join(vaultDir, ".brain", "propostas")).length, 1);

            const painel = readFileSync(join(vaultDir, "Início.md"), "utf-8");
            assert.match(painel, /1 proposta esperando revisão/);
            assert.equal(execFileSync("git", ["status", "--porcelain"], { cwd: vaultDir, encoding: "utf-8" }).trim(), "");
        });

        it("o aprendizado vai para aprendizados/ com frontmatter de data e projeto", () => {
            proporTres();
            marcar("BM25 ajuda em termos raros", "x");
            assert.equal(brain(["revisar", "aplicar"]).status, 0);

            assert.deepEqual(notas("decisoes"), []);
            const arquivos = notas("aprendizados");
            assert.equal(arquivos.length, 1);
            const nota = readFileSync(join(vaultDir, "projetos", SLUG, "aprendizados", arquivos[0] as string), "utf-8");
            assert.match(nota, /^---\ndata: \d{4}-\d{2}-\d{2}\nprojeto: revisao-fluxo\n/);
            assert.match(nota, /# BM25 ajuda em termos raros/);
            assert.match(nota, /Termos raros pesam no BM25\./);
            assert.match(nota, /visto no eval/);
        });

        it("linha riscada (~~…~~) descarta sem gravar nota", () => {
            proporTres();
            const linhas = pendente().split("\n").map((l) =>
                l.includes("Trocar fila por cron")
                    ? l.replace("decisão: Trocar fila por cron — menos peças", "~~decisão: Trocar fila por cron — menos peças~~")
                    : l);
            writeFileSync(join(vaultDir, "revisao-pendente.md"), linhas.join("\n"), "utf-8");

            assert.equal(brain(["revisar", "aplicar"]).status, 0);
            assert.doesNotMatch(pendente(), /Trocar fila por cron/);
            assert.deepEqual(notas("decisoes"), []);
        });

        it("sem nada marcado não muda nada nem comita", () => {
            proporTres();
            const antes = pendente();
            const commitsAntes = gitLog();
            assert.equal(brain(["revisar", "aplicar"]).status, 0);
            assert.equal(pendente(), antes);
            assert.equal(gitLog(), commitsAntes);
        });

        it("sem vault inicializado sai 0 sem criar arquivos", () => {
            rmSync(join(vaultDir, "revisao-pendente.md"));
            assert.equal(brain(["revisar", "aplicar"]).status, 0);
            assert.equal(existsSync(join(vaultDir, "revisao-pendente.md")), false);
        });
    });

    describe("aprovar e descartar pela CLI", () => {
        it("aprovar <id…> grava as notas e remove as linhas; descartar <id…> só remove", () => {
            assert.equal(propor([
                { tipo: "decisao", titulo: "Usar Redis no cache", conteudo: "c1", porque: "p1" },
                { tipo: "aprendizado", titulo: "BM25 ajuda", conteudo: "c2", porque: "p2" },
                { tipo: "decisao", titulo: "Trocar fila por cron", conteudo: "c3", porque: "p3" },
            ]).status, 0);
            const [idRedis, idBm25, idCron] = ids() as [string, string, string];

            const aprovar = brain(["revisar", "aprovar", idRedis, idBm25]);
            assert.equal(aprovar.status, 0, aprovar.stderr);
            assert.equal(notas("decisoes").length, 1);
            assert.equal(notas("aprendizados").length, 1);

            const descartar = brain(["revisar", "descartar", idCron]);
            assert.equal(descartar.status, 0, descartar.stderr);
            assert.equal(notas("decisoes").length, 1, "descartar não grava nota");
            assert.doesNotMatch(pendente(), /<!-- id:/);
            assert.deepEqual(readdirSync(join(vaultDir, ".brain", "propostas")), []);
            assert.match(readFileSync(join(vaultDir, "Início.md"), "utf-8"), /Nenhuma proposta esperando revisão/);
        });

        it("id desconhecido dá erro e não mexe no que existe", () => {
            assert.equal(propor([{ tipo: "decisao", titulo: "Um", conteudo: "c", porque: "p" }]).status, 0);
            const r = brain(["revisar", "aprovar", "deadbeef"]);
            assert.equal(r.status, 1);
            assert.match(r.stderr, /deadbeef/);
            assert.equal(ids().length, 1);
            assert.deepEqual(notas("decisoes"), []);
        });
    });

    it("sem subcomando ou com subcomando desconhecido mostra o uso e sai 2", () => {
        assert.equal(brain(["revisar"]).status, 2);
        assert.equal(brain(["revisar", "inexistente"]).status, 2);
    });
});
