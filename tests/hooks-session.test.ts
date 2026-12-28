import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
    chmodSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    readdirSync,
    rmSync,
    utimesSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";

const REPO_ROOT = resolve(import.meta.dirname, "..");
const BIN_BRAIN = join(REPO_ROOT, "bin", "brain");
const SLUG = "projeto-teste";

const RESPOSTA_BOA = [
    "<LOG>",
    "Implementei o hook de fim de sessão e decidi rodar o resumo no Haiku.",
    "</LOG>",
    "<ESTADO>",
    "# Estado — Projeto Teste",
    "",
    "## Onde parei",
    "- Hook de fim de sessão pronto.",
    "",
    "## Próximo passo",
    "- Instalar os hooks no settings.json.",
    "",
    "## Em aberto",
    "- Nada.",
    "</ESTADO>",
    "",
].join("\n");

type Resultado = { status: number | null; stdout: string; stderr: string };

function jsonl(linhas: unknown[]): string {
    return `${linhas.map((l) => JSON.stringify(l)).join("\n")}\n`;
}

function conversa(mensagensUsuario: number): string {
    const linhas: unknown[] = [];
    for (let i = 1; i <= mensagensUsuario; i++) {
        linhas.push({ type: "user", message: { role: "user", content: `pergunta ${i}` } });
        linhas.push({
            type: "assistant",
            message: {
                role: "assistant",
                content: [
                    { type: "thinking", thinking: "segredo interno" },
                    { type: "text", text: `resposta ${i}` },
                    { type: "tool_use", id: `t${i}`, name: "Bash", input: { command: "ls" } },
                ],
            },
        });
        linhas.push({
            type: "user",
            message: {
                role: "user",
                content: [{ type: "tool_result", tool_use_id: `t${i}`, content: "SAIDA-DE-FERRAMENTA" }],
            },
        });
    }
    return jsonl(linhas);
}

describe("hooks do Claude Code", () => {
    let tempRoot: string;
    let vaultDir: string;
    let repoDir: string;
    let foraDir: string;
    let fakeClaude: string;
    let stdinLog: string;
    let envLog: string;
    let env: NodeJS.ProcessEnv;

    function brain(args: string[], input?: string, extraEnv: NodeJS.ProcessEnv = {}): Resultado {
        const result = spawnSync(BIN_BRAIN, args, {
            cwd: REPO_ROOT,
            env: { ...env, ...extraEnv },
            input,
            encoding: "utf-8",
        });
        return { status: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
    }

    function payload(cwd: string, transcriptPath: string, evento: string): string {
        return JSON.stringify({
            session_id: "sessao-1",
            transcript_path: transcriptPath,
            cwd,
            hook_event_name: evento,
        });
    }

    function gravarTranscript(conteudo: string): string {
        const caminho = join(tempRoot, "transcript.jsonl");
        writeFileSync(caminho, conteudo, "utf-8");
        return caminho;
    }

    function processar(transcriptPath: string, cwd: string = repoDir): Resultado {
        const arquivo = join(tempRoot, "payload.json");
        writeFileSync(arquivo, payload(cwd, transcriptPath, "SessionEnd"), "utf-8");
        const resultado = brain(["hook", "session-end", "--processar", arquivo]);
        assert.equal(existsSync(arquivo), false, "o payload temporário deve ser removido");
        return resultado;
    }

    function lerSaude(): Record<string, { ok: boolean; detail?: string }> {
        const file = join(vaultDir, ".brain", "saude.json");
        return existsSync(file) ? JSON.parse(readFileSync(file, "utf-8")) : {};
    }

    function logDoDia(): string {
        const dir = join(vaultDir, "projetos", SLUG, "log");
        if (!existsSync(dir)) {
            return "";
        }
        return readdirSync(dir)
            .map((nome) => readFileSync(join(dir, nome), "utf-8"))
            .join("\n");
    }

    function estadoDoVault(): string {
        return readFileSync(join(vaultDir, "projetos", SLUG, "estado.md"), "utf-8");
    }

    function git(...args: string[]): string {
        return execFileSync("git", args, { cwd: vaultDir, encoding: "utf-8" });
    }

    beforeEach(() => {
        tempRoot = mkdtempSync(join(tmpdir(), "brain-hooks-test-"));
        vaultDir = join(tempRoot, "vault");
        repoDir = join(tempRoot, "repo");
        foraDir = join(tempRoot, "fora");
        mkdirSync(repoDir);
        mkdirSync(foraDir);

        stdinLog = join(tempRoot, "claude-stdin.txt");
        envLog = join(tempRoot, "claude-env.txt");
        fakeClaude = join(tempRoot, "fake-claude.sh");
        // Falso `claude`: guarda o prompt e a variável anti-recursão e devolve blocos fixos.
        writeFileSync(
            fakeClaude,
            [
                "#!/bin/sh",
                'cat > "$FAKE_CLAUDE_STDIN"',
                'echo "disabled=${BRAIN_HOOKS_DISABLED:-}" > "$FAKE_CLAUDE_ENV"',
                'echo "args=$*" >> "$FAKE_CLAUDE_ENV"',
                '[ -n "${FAKE_CLAUDE_SLEEP:-}" ] && sleep "$FAKE_CLAUDE_SLEEP"',
                'cat "$FAKE_CLAUDE_REPLY"',
                "",
            ].join("\n"),
            "utf-8",
        );
        chmodSync(fakeClaude, 0o755);
        const reply = join(tempRoot, "reply.txt");
        writeFileSync(reply, RESPOSTA_BOA, "utf-8");

        env = {
            ...process.env,
            BRAIN_HOME: vaultDir,
            BRAIN_CLAUDE_BIN: fakeClaude,
            FAKE_CLAUDE_STDIN: stdinLog,
            FAKE_CLAUDE_ENV: envLog,
            FAKE_CLAUDE_REPLY: reply,
        };
        delete env["BRAIN_HOOKS_DISABLED"];

        assert.equal(brain(["init"]).status, 0);
        assert.equal(brain(["projetos", "add", SLUG, "--repo", repoDir]).status, 0);
    });

    afterEach(() => {
        rmSync(tempRoot, { recursive: true, force: true });
    });

    describe("session-start", () => {
        it("dentro de projeto devolve o estado em hookSpecificOutput.additionalContext", () => {
            writeFileSync(
                join(vaultDir, "projetos", SLUG, "estado.md"),
                "# Estado — X\n\n## Onde parei\n- no hook\n",
                "utf-8",
            );

            const subpasta = join(repoDir, "src");
            mkdirSync(subpasta);
            const r = brain(["hook", "session-start"], payload(subpasta, "/dev/null", "SessionStart"));

            assert.equal(r.status, 0);
            const saida = JSON.parse(r.stdout) as {
                hookSpecificOutput: { hookEventName: string; additionalContext: string };
            };
            assert.equal(saida.hookSpecificOutput.hookEventName, "SessionStart");
            assert.match(saida.hookSpecificOutput.additionalContext, /Onde parei/);
            assert.match(saida.hookSpecificOutput.additionalContext, /no hook/);
            assert.doesNotMatch(saida.hookSpecificOutput.additionalContext, /Propostas pendentes/);
        });

        it("traz os títulos das decisões, sem passar do teto nem cortar o estado", () => {
            const dir = join(vaultDir, "projetos", SLUG, "decisoes");
            mkdirSync(dir, { recursive: true });
            for (let i = 0; i < 200; i++) {
                writeFileSync(join(dir, `n${i}.md`), `# Decisão ${i} com um título de tamanho bem comum\n`);
            }
            writeFileSync(join(vaultDir, "projetos", SLUG, "estado.md"), `# Estado\n${"- item do estado\n".repeat(100)}FIM-DO-ESTADO\n`);

            const r = brain(["hook", "session-start"], payload(repoDir, "/dev/null", "SessionStart"));
            const contexto = (JSON.parse(r.stdout) as {
                hookSpecificOutput: { additionalContext: string };
            }).hookSpecificOutput.additionalContext;
            assert.match(contexto, /FIM-DO-ESTADO/);
            assert.match(contexto, /- Decisão \d+ com um título/);
            assert.match(contexto, /e mais \d+ mais antigos/);
            assert.ok(contexto.length <= 9_000, String(contexto.length));

            const puro = brain(["estado", SLUG]).stdout;
            assert.doesNotMatch(puro, /Decisão \d+/, "o estado puro pode voltar por --set");
            assert.match(brain(["estado", SLUG, "--com-notas"]).stdout, /Decisão \d+/);
        });

        it("nota ilegível tira os títulos, mas o estado continua chegando", () => {
            mkdirSync(join(vaultDir, "projetos", SLUG, "decisoes", "pasta.md"), { recursive: true });
            writeFileSync(join(vaultDir, "projetos", SLUG, "estado.md"), "# Estado\n- segue aqui\n");
            const r = brain(["hook", "session-start"], payload(repoDir, "/dev/null", "SessionStart"));
            assert.match(r.stdout, /segue aqui/);
        });

        it("inclui só a seção do projeto em revisao-pendente.md", () => {
            writeFileSync(
                join(vaultDir, "revisao-pendente.md"),
                [
                    "# Revisão pendente",
                    "",
                    `## ${SLUG}`,
                    "- [ ] decisão: usar Haiku no fim de sessão",
                    "",
                    "## outro-projeto",
                    "- [ ] proposta que não é deste projeto",
                    "",
                ].join("\n"),
                "utf-8",
            );

            const r = brain(["hook", "session-start"], payload(repoDir, "/dev/null", "SessionStart"));
            const contexto = (JSON.parse(r.stdout) as {
                hookSpecificOutput: { additionalContext: string };
            }).hookSpecificOutput.additionalContext;

            assert.match(contexto, /Propostas pendentes de revisão/);
            assert.match(contexto, /usar Haiku/);
            assert.doesNotMatch(contexto, /não é deste projeto/);
        });

        it("fora de projeto, com JSON inválido ou sem stdin: saída vazia e exit 0", () => {
            const fora = brain(["hook", "session-start"], payload(foraDir, "/dev/null", "SessionStart"));
            assert.equal(fora.status, 0);
            assert.equal(fora.stdout, "");

            const invalido = brain(["hook", "session-start"], "isto não é json");
            assert.equal(invalido.status, 0);
            assert.equal(invalido.stdout, "");

            const vazio = brain(["hook", "session-start"], "");
            assert.equal(vazio.status, 0);
            assert.equal(vazio.stdout, "");
        });

        it("com BRAIN_HOOKS_DISABLED sai vazio mesmo dentro de projeto", () => {
            const r = brain(["hook", "session-start"], payload(repoDir, "/dev/null", "SessionStart"), {
                BRAIN_HOOKS_DISABLED: "1",
            });
            assert.equal(r.status, 0);
            assert.equal(r.stdout, "");
        });
    });

    describe("session-end --processar", () => {
        it("sessão trivial (menos de 3 mensagens do usuário) não chama o modelo nem grava nada", () => {
            const estadoAntes = estadoDoVault();
            const r = processar(gravarTranscript(conversa(2)));

            assert.equal(r.status, 0);
            assert.equal(existsSync(stdinLog), false, "o modelo não deve ser chamado");
            assert.equal(logDoDia(), "");
            assert.equal(estadoDoVault(), estadoAntes);
        });

        it("sucesso: grava log, reescreve o estado, commita e registra saúde ok", () => {
            const r = processar(gravarTranscript(conversa(3)));
            assert.equal(r.status, 0, r.stderr);

            assert.match(logDoDia(), /Resumo da sessão \(Claude Code\)/);
            assert.match(logDoDia(), /rodar o resumo no Haiku/);
            assert.match(estadoDoVault(), /Hook de fim de sessão pronto/);
            assert.doesNotMatch(estadoDoVault(), /<ESTADO>|<LOG>/);

            assert.match(git("log", "-1", "--format=%s"), new RegExp(`sessão\\(${SLUG}\\)`));
            assert.doesNotMatch(git("log", "-1", "--format=%B"), /Co-Authored-By/i);
            assert.equal(git("status", "--porcelain").trim(), "", "nada deve ficar sem commit");

            assert.equal(lerSaude()["hook-session-end"]?.ok, true);
        });

        it("estado-hash.json quebrado: a sessão termina bem, o arquivo não muda e a Saúde avisa", () => {
            const arquivo = join(vaultDir, ".brain", "estado-hash.json");
            const quebrado = `{\n  "outro": "abc"\n}\n}\n`;
            writeFileSync(arquivo, quebrado, "utf-8");

            const r = processar(gravarTranscript(conversa(3)));

            assert.equal(r.status, 0, r.stderr);
            assert.match(estadoDoVault(), /Hook de fim de sessão pronto/);
            assert.equal(readFileSync(arquivo, "utf-8"), quebrado);
            assert.equal(lerSaude()["hook-session-end"]?.ok, true);
            assert.equal(lerSaude()["estado-interno"]?.ok, false);
        });

        it("manda ao modelo só o texto da conversa (sem ferramenta/thinking), o estado atual e BRAIN_HOOKS_DISABLED=1", () => {
            processar(gravarTranscript(conversa(3)));

            const prompt = readFileSync(stdinLog, "utf-8");
            assert.match(prompt, /pergunta 1/);
            assert.match(prompt, /resposta 3/);
            assert.doesNotMatch(prompt, /SAIDA-DE-FERRAMENTA/);
            assert.doesNotMatch(prompt, /segredo interno/);
            assert.match(prompt, /Projeto recém-registrado/, "o estado atual entra como base");

            const ambiente = readFileSync(envLog, "utf-8");
            assert.match(ambiente, /disabled=1/);
            assert.match(ambiente, /--model haiku/);
        });

        it("resposta malformada: estado intacto e saúde com falha", () => {
            writeFileSync(env["FAKE_CLAUDE_REPLY"] as string, "Claro! Aqui vai um resumo solto, sem blocos.", "utf-8");
            const estadoAntes = estadoDoVault();

            const r = processar(gravarTranscript(conversa(3)));

            assert.notEqual(r.status, 0);
            assert.equal(estadoDoVault(), estadoAntes);
            assert.equal(logDoDia(), "");
            const saude = lerSaude()["hook-session-end"];
            assert.equal(saude?.ok, false);
            assert.match(saude?.detail ?? "", /blocos/);
        });

        it("só o bloco de log: grava o log, não toca no estado e registra falha", () => {
            writeFileSync(env["FAKE_CLAUDE_REPLY"] as string, "<LOG>\nfiz uma coisa\n</LOG>\n", "utf-8");
            const estadoAntes = estadoDoVault();

            processar(gravarTranscript(conversa(3)));

            assert.match(logDoDia(), /fiz uma coisa/);
            assert.equal(estadoDoVault(), estadoAntes);
            assert.equal(lerSaude()["hook-session-end"]?.ok, false);
        });

        it("falha do binário do modelo: não grava nada e registra falha", () => {
            const estadoAntes = estadoDoVault();
            const r = brain(
                ["hook", "session-end", "--processar", (() => {
                    const arquivo = join(tempRoot, "payload2.json");
                    writeFileSync(arquivo, payload(repoDir, gravarTranscript(conversa(3)), "SessionEnd"));
                    return arquivo;
                })()],
                undefined,
                { BRAIN_CLAUDE_BIN: join(tempRoot, "nao-existe") },
            );

            assert.notEqual(r.status, 0);
            assert.equal(estadoDoVault(), estadoAntes);
            assert.equal(lerSaude()["hook-session-end"]?.ok, false);
        });

        it("transcript inexistente é sessão sem conversa: trivial, sem falha e sem chamar o modelo", () => {
            // Ex.: `claude mcp list` dispara SessionEnd sem nunca gravar transcript.
            const arquivo = join(tempRoot, "payload-sem-transcript.json");
            writeFileSync(arquivo, payload(repoDir, join(tempRoot, "nao-existe.jsonl"), "SessionEnd"), "utf-8");
            const estadoAntes = estadoDoVault();

            const r = brain(["hook", "session-end", "--processar", arquivo]);

            assert.equal(r.status, 0);
            assert.equal(existsSync(stdinLog), false, "o modelo não deve ser chamado");
            assert.equal(estadoDoVault(), estadoAntes);
            assert.equal(lerSaude()["hook-session-end"], undefined);
        });

        it("transcript ilegível (existe, mas não dá para ler) registra falha e mantém o payload", () => {
            const arquivo = join(tempRoot, "payload-transcript-ilegivel.json");
            const transcript = join(tempRoot, "transcript-e-diretorio.jsonl");
            mkdirSync(transcript); // ler um diretório como arquivo falha com EISDIR
            writeFileSync(arquivo, payload(repoDir, transcript, "SessionEnd"), "utf-8");
            const estadoAntes = estadoDoVault();

            const r = brain(["hook", "session-end", "--processar", arquivo]);

            assert.notEqual(r.status, 0);
            assert.equal(existsSync(arquivo), true, "o payload deve ser mantido para análise");
            assert.equal(existsSync(stdinLog), false, "o modelo não deve ser chamado");
            assert.equal(estadoDoVault(), estadoAntes);
            const saude = lerSaude()["hook-session-end"];
            assert.equal(saude?.ok, false);
            assert.match(saude?.detail ?? "", /transcript ilegível/);
            assert.ok(saude?.detail?.includes(transcript), "o motivo cita o caminho do transcript");
        });

        it("transcript legível porém vazio continua sendo sessão trivial (sem falha, payload removido)", () => {
            const r = processar(gravarTranscript(""));
            assert.equal(r.status, 0);
            assert.equal(existsSync(stdinLog), false);
            assert.equal(lerSaude()["hook-session-end"], undefined);
        });

        it("dois --processar concorrentes no mesmo projeto se enfileiram: o estado final parte do primeiro e o log tem os dois", async () => {
            // Falso `claude` com contador: lê "rodada-N" no estado atual do prompt e devolve N+1.
            // Sem trava, os dois leriam o mesmo estado e ambos devolveriam rodada-1.
            const contador = join(tempRoot, "fake-contador.sh");
            writeFileSync(
                contador,
                [
                    "#!/bin/sh",
                    'prompt=$(cat)',
                    "sleep 1",
                    "if printf '%s' \"$prompt\" | grep -q 'rodada-1'; then n=2; else n=1; fi",
                    'printf "<LOG>\\nlog da rodada-%s\\n</LOG>\\n<ESTADO>\\n# Estado\\n\\n## Onde parei\\n- rodada-%s\\n</ESTADO>\\n" "$n" "$n"',
                    "",
                ].join("\n"),
                "utf-8",
            );
            chmodSync(contador, 0o755);

            const transcript = gravarTranscript(conversa(3));
            const executar = (nome: string): Promise<number | null> => {
                const arquivo = join(tempRoot, `payload-${nome}.json`);
                writeFileSync(arquivo, payload(repoDir, transcript, "SessionEnd"), "utf-8");
                return new Promise((resolver, rejeitar) => {
                    const filho = spawn(BIN_BRAIN, ["hook", "session-end", "--processar", arquivo], {
                        cwd: REPO_ROOT,
                        env: { ...env, BRAIN_CLAUDE_BIN: contador },
                        stdio: "ignore",
                    });
                    filho.on("error", rejeitar);
                    filho.on("close", resolver);
                });
            };

            const codigos = await Promise.all([executar("a"), executar("b")]);

            assert.deepEqual(codigos, [0, 0]);
            assert.match(estadoDoVault(), /rodada-2/, "a segunda execução parte do estado da primeira");
            assert.doesNotMatch(estadoDoVault(), /rodada-1/);
            const log = logDoDia();
            assert.match(log, /log da rodada-1/);
            assert.match(log, /log da rodada-2/);
            assert.equal(git("status", "--porcelain").trim(), "");
            assert.equal(existsSync(join(vaultDir, ".brain", "locks", `projeto-${SLUG}`)), false, "trava liberada");
        });

        it("pasta fora de projeto: não faz nada", () => {
            const r = processar(gravarTranscript(conversa(3)), foraDir);
            assert.equal(r.status, 0);
            assert.equal(existsSync(stdinLog), false);
        });
    });

    describe("session-end (hook)", () => {
        it("sai sem esperar o modelo: o trabalho pesado acontece num filho destacado", async () => {
            const transcript = gravarTranscript(conversa(3));
            // O falso `claude` demora 3s; o hook precisa voltar antes disso.
            const inicio = Date.now();
            const r = brain(["hook", "session-end"], payload(repoDir, transcript, "SessionEnd"), {
                FAKE_CLAUDE_SLEEP: "3",
            });
            const duracao = Date.now() - inicio;

            assert.equal(r.status, 0);
            assert.equal(r.stdout, "");
            assert.ok(duracao < 2500, `o hook levou ${duracao}ms e deveria voltar antes do modelo`);
            assert.equal(logDoDia(), "", "o log ainda não pode existir: o filho está trabalhando");

            const limite = Date.now() + 30_000;
            while (!/Haiku/.test(logDoDia()) && Date.now() < limite) {
                await new Promise((r2) => setTimeout(r2, 200));
            }
            assert.match(logDoDia(), /rodar o resumo no Haiku/);
            // Espera o commit terminar antes de a limpeza apagar o vault.
            while (git("status", "--porcelain").trim() !== "" && Date.now() < limite) {
                await new Promise((r2) => setTimeout(r2, 200));
            }
        });

        it("com BRAIN_HOOKS_DISABLED não dispara nada nem grava payload", () => {
            const r = brain(
                ["hook", "session-end"],
                payload(repoDir, gravarTranscript(conversa(3)), "SessionEnd"),
                { BRAIN_HOOKS_DISABLED: "1" },
            );
            assert.equal(r.status, 0);
            const pendentes = existsSync(join(vaultDir, ".brain"))
                ? readdirSync(join(vaultDir, ".brain")).filter((n) => n.startsWith("hook-session-end-"))
                : [];
            assert.deepEqual(pendentes, []);
        });

        it("fora de projeto ou com JSON inválido sai com 0 sem gravar payload", () => {
            const fora = brain(["hook", "session-end"], payload(foraDir, "/dev/null", "SessionEnd"));
            const invalido = brain(["hook", "session-end"], "lixo");
            assert.equal(fora.status, 0);
            assert.equal(invalido.status, 0);
            const pendentes = readdirSync(join(vaultDir, ".brain")).filter((n) =>
                n.startsWith("hook-session-end-"),
            );
            assert.deepEqual(pendentes, []);
        });
    });

    describe("cadastro automático de repos", () => {
        function gitRepo(nome: string): string {
            const dir = join(tempRoot, nome);
            mkdirSync(dir);
            const g = (...args: string[]) =>
                execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: dir });
            g("init", "-q");
            g("commit", "-q", "--allow-empty", "-m", "inicio");
            return dir;
        }

        function projetoMd(slug: string): string | null {
            const caminho = join(vaultDir, "projetos", slug, "projeto.md");
            return existsSync(caminho) ? readFileSync(caminho, "utf-8") : null;
        }

        it("sessão de trabalho num repo novo cadastra o projeto com ritmo livre", () => {
            const repo = gitRepo("Meu Repo Novo");
            const r = processar(gravarTranscript(conversa(3)), repo);

            assert.equal(r.status, 0, r.stderr);
            const md = projetoMd("meu-repo-novo");
            assert.ok(md !== null, "projeto deve ser criado a partir do nome da pasta");
            assert.match(md, /ritmo: livre/);
            assert.match(md, /nome: Meu Repo Novo/);
            assert.ok(existsSync(join(vaultDir, "projetos", "meu-repo-novo", "log")));
        });

        it("sessão trivial (menos de 3 mensagens) não cadastra nada", () => {
            const repo = gitRepo("so-uma-pergunta");
            processar(gravarTranscript(conversa(1)), repo);
            assert.equal(projetoMd("so-uma-pergunta"), null);
        });

        it("worktree fora da pasta do repo conta como o repo principal", () => {
            const repo = gitRepo("principal");
            const worktree = join(tempRoot, "workspaces", "principal", "minha-branch");
            execFileSync("git", ["worktree", "add", "-q", "-b", "minha-branch", worktree], { cwd: repo });

            processar(gravarTranscript(conversa(3)), worktree);

            assert.ok(projetoMd("principal") !== null);
            assert.equal(projetoMd("minha-branch"), null, "não pode virar projeto separado");
            const projetos = readdirSync(join(vaultDir, "projetos")).sort();
            assert.deepEqual(projetos, ["principal", SLUG].sort());
        });

        function gravarProjetoInvalido(slug: string, repo: string): void {
            const dir = join(vaultDir, "projetos", slug);
            mkdirSync(dir, { recursive: true });
            writeFileSync(join(dir, "projeto.md"), `---\nrepo: ${repo}\nritmo: anual\n---\n`, "utf-8");
        }

        it("com projeto.md inválido não cadastra repo novo: ele pode ser o do projeto pulado", () => {
            const repo = gitRepo("heitor-docs");
            gravarProjetoInvalido("ic", repo); // slug diferente do nome da pasta

            processar(gravarTranscript(conversa(3)), repo);

            assert.equal(projetoMd("heitor-docs"), null, "não pode nascer um projeto duplicado");
            const saude = lerSaude()["hook-session-end"];
            assert.equal(saude?.ok, false);
            assert.match(saude?.detail ?? "", /heitor-docs.*não foi cadastrado.*\bic\b/s);
        });

        it("projeto.md inválido de um vizinho não impede o log de um projeto válido", () => {
            gravarProjetoInvalido("vizinho", join(tempRoot, "outro-repo"));

            const r = processar(gravarTranscript(conversa(3)));

            assert.equal(r.status, 0, r.stderr);
            assert.match(logDoDia(), /hook de fim de sessão/);
        });

        it("pasta que não é repo git não vira projeto", () => {
            processar(gravarTranscript(conversa(3)), foraDir);
            assert.deepEqual(readdirSync(join(vaultDir, "projetos")), [SLUG]);
        });

        it("brain log num repo novo (caminho do Codex) cadastra o projeto e grava o log", () => {
            const repo = gitRepo("fireworks-buildathon");
            const r = spawnSync(BIN_BRAIN, ["log", "--titulo", "primeiro passo"], {
                cwd: repo,
                env,
                input: "- Feito: setup\n",
                encoding: "utf-8",
            });

            assert.equal(r.status, 0, r.stderr);
            assert.match(projetoMd("fireworks-buildathon") ?? "", /ritmo: livre/);
            const logDir = join(vaultDir, "projetos", "fireworks-buildathon", "log");
            assert.match(readdirSync(logDir).map((n) => readFileSync(join(logDir, n), "utf-8")).join(), /primeiro passo/);

            // Fora de repo git continua recusando.
            const fora = spawnSync(BIN_BRAIN, ["log", "--titulo", "x"], { cwd: foraDir, env, input: "", encoding: "utf-8" });
            assert.equal(fora.status, 1);
        });
    });

    describe("session-end --recuperar", () => {
        // Payload deixado por um processo morto: o nome carrega o horário do fim da sessão.
        function payloadOrfao(terminouEm: Date, idadeMs: number, transcript: string): string {
            const dir = join(vaultDir, ".brain");
            mkdirSync(dir, { recursive: true });
            const arquivo = join(dir, `hook-session-end-${terminouEm.getTime()}-abc123.json`);
            writeFileSync(arquivo, payload(repoDir, transcript, "SessionEnd"), "utf-8");
            const quando = new Date(Date.now() - idadeMs);
            utimesSync(arquivo, quando, quando);
            return arquivo;
        }

        it("órfão antigo vira log no dia original e não toca o estado.md", () => {
            const estadoAntes = "# Estado — atual\n\n## Onde parei\n- coisa de hoje\n";
            writeFileSync(join(vaultDir, "projetos", SLUG, "estado.md"), estadoAntes, "utf-8");
            const transcript = gravarTranscript(conversa(3));
            const terminouEm = new Date(Date.UTC(2026, 11, 3, 15, 0));
            const arquivo = payloadOrfao(terminouEm, 2 * 60 * 60_000, transcript);

            const r = brain(["hook", "session-end", "--recuperar"]);

            assert.equal(r.status, 0);
            assert.match(r.stdout, /^1 sessão/);
            assert.equal(existsSync(arquivo), false, "payload recuperado deve sumir");
            const logDia = join(vaultDir, "projetos", SLUG, "log", "2026-12-03.md");
            assert.ok(existsSync(logDia), "log vai para o dia em que a sessão terminou");
            assert.match(readFileSync(logDia, "utf-8"), /recuperada/);
            assert.match(readFileSync(logDia, "utf-8"), /hook de fim de sessão/);
            assert.equal(estadoDoVault(), estadoAntes, "estado atual não pode ser sobrescrito");
            assert.match(git("log", "-1", "--format=%s"), /log recuperado de 2026-12-03/);
        });

        it("recuperação que falha guarda o payload como 'falhou' e não tenta de novo", () => {
            const transcript = gravarTranscript(conversa(3));
            const arquivo = payloadOrfao(new Date(Date.UTC(2026, 11, 4, 23, 52)), 2 * 60 * 60_000, transcript);
            const semModelo = { BRAIN_CLAUDE_BIN: join(tempRoot, "nao-existe") };

            const r = brain(["hook", "session-end", "--recuperar"], undefined, semModelo);

            assert.equal(r.status, 0);
            assert.match(r.stdout, /^0 sessão/);
            assert.equal(existsSync(arquivo), false);
            const restantes = readdirSync(join(vaultDir, ".brain")).filter((n) => n.startsWith("hook-session-"));
            assert.equal(restantes.length, 1);
            assert.match(restantes[0] ?? "", /^hook-session-falhou-/);

            // Uma segunda varredura não pega o que falhou.
            const r2 = brain(["hook", "session-end", "--recuperar"], undefined, semModelo);
            assert.match(r2.stdout, /^0 sessão/);
            assert.equal(lerSaude()["hook-session-end"]?.ok, false);
        });

        it("estado vazio aceita a sessão recuperada; uma sessão mais velha depois não o sobrescreve", () => {
            // Projeto recém-cadastrado: estado ainda é o modelo vazio.
            writeFileSync(
                join(vaultDir, "projetos", SLUG, "estado.md"),
                "# Estado — projeto-teste\n\n## Onde parei\n- Projeto recém-registrado.\n\n## Próximo passo\n- Definir o primeiro foco de trabalho.\n\n## Em aberto\n- (nenhum item registrado)\n",
                "utf-8",
            );
            const transcript = gravarTranscript(conversa(3));
            payloadOrfao(new Date(Date.UTC(2026, 11, 10, 15, 0)), 2 * 60 * 60_000, transcript);
            brain(["hook", "session-end", "--recuperar"]);
            assert.match(estadoDoVault(), /Hook de fim de sessão pronto/, "modelo vazio recebe o estado");

            // Agora chega uma sessão de antes (03/12): mais velha que o carimbo (10/12).
            const reply = join(tempRoot, "reply.txt");
            writeFileSync(reply, RESPOSTA_BOA.replace("Hook de fim de sessão pronto.", "FOTO VELHA"), "utf-8");
            payloadOrfao(new Date(Date.UTC(2026, 11, 3, 15, 0)), 2 * 60 * 60_000, transcript);
            brain(["hook", "session-end", "--recuperar"]);

            assert.doesNotMatch(estadoDoVault(), /FOTO VELHA/);
            assert.ok(existsSync(join(vaultDir, "projetos", SLUG, "log", "2026-12-03.md")), "o log entra mesmo assim");
        });

        it("falha do modelo registra o erro real, não o log do mise que vem antes", () => {
            const barulhento = join(tempRoot, "claude-barulhento.sh");
            writeFileSync(
                barulhento,
                [
                    "#!/bin/sh",
                    "cat > /dev/null",
                    "echo 'mise ~/.config/mise/config.toml tools: claude@2.1.325' >&2",
                    "echo 'mise ████ 1/1 · installed 0 tools' >&2",
                    "echo 'API Error: limite de uso atingido' >&2",
                    "exit 1",
                    "",
                ].join("\n"),
                "utf-8",
            );
            chmodSync(barulhento, 0o755);
            payloadOrfao(new Date(Date.UTC(2026, 11, 5, 12, 0)), 2 * 60 * 60_000, gravarTranscript(conversa(3)));

            brain(["hook", "session-end", "--recuperar"], undefined, { BRAIN_CLAUDE_BIN: barulhento });

            const detalhe = lerSaude()["hook-session-end"]?.detail ?? "";
            assert.match(detalhe, /limite de uso atingido/);
            assert.doesNotMatch(detalhe, /mise/);
        });

        it("payload recente (processamento ainda em curso) não é tocado", () => {
            const transcript = gravarTranscript(conversa(3));
            const arquivo = payloadOrfao(new Date(), 5 * 60_000, transcript);

            const r = brain(["hook", "session-end", "--recuperar"]);

            assert.equal(r.status, 0);
            assert.match(r.stdout, /^0 sessão/);
            assert.equal(existsSync(arquivo), true);
            assert.equal(existsSync(stdinLog), false, "o modelo não pode ser chamado");
        });
    });
});
