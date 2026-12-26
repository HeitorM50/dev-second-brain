import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";

// Prova que falha de agente agendado chega à Saúde. Roda os scripts de verdade, com
// vault temporário e um `claude` falso no PATH: nada aqui toca o vault nem gasta cota.

const REPO = join(import.meta.dirname, "..");
const BRAIN = join(REPO, "bin", "brain");

type Saude = Record<string, { ok: boolean; detail?: string }>;

describe("saúde dos agentes agendados", () => {
    let raiz: string;
    let vault: string;

    beforeEach(() => {
        raiz = mkdtempSync(join(tmpdir(), "brain-saude-agentes-"));
        vault = join(raiz, "vault");
        mkdirSync(join(raiz, "bin"), { recursive: true });
        mkdirSync(join(vault, ".brain"), { recursive: true });
    });
    afterEach(() => rmSync(raiz, { recursive: true, force: true }));

    function projetoComLog(slug: string): void {
        const dir = join(vault, "projetos", slug);
        mkdirSync(join(dir, "log"), { recursive: true });
        writeFileSync(
            join(dir, "projeto.md"),
            `---\nnome: ${slug}\nrepo: ${raiz}\nstatus: ativo\nritmo: livre\n---\n`,
        );
        writeFileSync(join(dir, "estado.md"), `# Estado — ${slug}\n`);
        writeFileSync(join(dir, "log", "2026-12-25.md"), "## 10:00 · Sessão\nTrocamos A por B.\n\n");
    }

    /** `corpo` recebe o prompt já lido em $prompt. */
    function claudeFalso(corpo: string): void {
        const bin = join(raiz, "bin", "claude");
        writeFileSync(bin, `#!/usr/bin/env bash\nprompt=$(cat)\n${corpo}\n`);
        chmodSync(bin, 0o755);
    }

    function rodar(cmd: string, args: string[]) {
        return spawnSync(cmd, args, {
            encoding: "utf-8",
            env: {
                ...process.env,
                PATH: `${join(raiz, "bin")}${delimiter}${process.env["PATH"] ?? ""}`,
                HOME: raiz,
                XDG_STATE_HOME: join(raiz, "state"),
                BRAIN_HOME: vault,
                // Porta fechada: a busca de notas parecidas cai no plano B, sem rede.
                OLLAMA_HOST: "http://127.0.0.1:9",
                OLLAMA_URL: "http://127.0.0.1:9",
            },
        });
    }
    const script = (nome: string, ...args: string[]) => rodar("bash", [join(REPO, "scripts", nome), ...args]);

    function saude(): Saude {
        const arquivo = join(vault, ".brain", "saude.json");
        return existsSync(arquivo) ? JSON.parse(readFileSync(arquivo, "utf-8")) as Saude : {};
    }

    it("claude falha: a Saúde fica vermelha com projeto e motivo, e o painel já mostra", () => {
        projetoComLog("alfa");
        claudeFalso('echo "mise instalando"; echo "Limite atingido"; exit 1');
        script("agente-headless.sh", "revisao");

        const item = saude()["agente-revisao"];
        assert.equal(item?.ok, false);
        assert.match(item?.detail ?? "", /alfa/);
        assert.match(item?.detail ?? "", /Limite atingido/);
        assert.doesNotMatch(item?.detail ?? "", /mise/);
        assert.match(readFileSync(join(vault, "Início.md"), "utf-8"), /agente-revisao: falha/);
    });

    it("motivo escrito no stderr também chega à Saúde", () => {
        projetoComLog("alfa");
        claudeFalso('echo "sem conexão" >&2; exit 1');
        script("agente-headless.sh", "revisao");
        assert.match(saude()["agente-revisao"]?.detail ?? "", /sem conexão/);
    });

    it("um projeto falha e o seguinte passa: continua vermelha", () => {
        projetoComLog("alfa");
        projetoComLog("beta");
        claudeFalso('if [[ "$prompt" == *\'projeto="alfa"\'* ]]; then echo "quebrou"; exit 1; fi; echo "[]"');
        script("agente-headless.sh", "revisao");
        assert.equal(saude()["agente-revisao"]?.ok, false);
        assert.match(saude()["agente-revisao"]?.detail ?? "", /1 falha.*alfa/);
    });

    it("rodada boa depois de uma falha volta para verde, no painel também", () => {
        projetoComLog("alfa");
        claudeFalso("exit 1");
        script("agente-headless.sh", "revisao");
        assert.equal(saude()["agente-revisao"]?.ok, false);

        claudeFalso('echo "[]"');
        script("agente-headless.sh", "revisao");
        assert.equal(saude()["agente-revisao"]?.ok, true);
        assert.match(readFileSync(join(vault, "Início.md"), "utf-8"), /agente-revisao: ok/);
    });

    it("ruído do mise no stdout não entra no markdown gravado", () => {
        projetoComLog("alfa");
        // Estado igual ao modelo inicial: é o caso que o job `estado` pode reescrever.
        writeFileSync(join(vault, "projetos", "alfa", "estado.md"), "");
        claudeFalso('printf "mise ~/x tools: claude\\n# Estado — alfa\\n\\n## Onde parei\\n- a\\n\\n## Próximo passo\\n- b\\n\\n## Em aberto\\n- c\\n"');
        script("agente-headless.sh", "estado");
        assert.equal(saude()["agente-estado"]?.ok, true);
        assert.match(readFileSync(join(vault, "projetos", "alfa", "estado.md"), "utf-8"), /^# Estado — alfa\n/);
    });

    it("--seco é ensaio: não mexe na Saúde", () => {
        projetoComLog("alfa");
        claudeFalso("exit 1");
        script("agente-headless.sh", "revisao", "--seco", "alfa");
        assert.equal(saude()["agente-revisao"], undefined);
    });

    it("caixa: claude falho é registrado e o código de saída continua sendo de erro", () => {
        writeFileSync(join(vault, "caixa.md"), "# Caixa de entrada\n\n2026-12-25 10:00 • comprar pão\n");
        claudeFalso('echo "Limite atingido"; exit 1');
        const r = script("caixa-headless.sh");
        assert.notEqual(r.status, 0);
        assert.equal(saude()["agente-caixa"]?.ok, false);
        assert.match(saude()["agente-caixa"]?.detail ?? "", /Limite atingido/);
    });

    it("importar: claude falho é registrado e a conversa continua pendente", () => {
        projetoComLog("alfa");
        const texto = "Preciso escolher o banco do projeto alfa e quero comparar as opções com calma. ".repeat(8);
        const no = (id: string, parent: string | null, role: string | null, parte: string, children: string[]) => ({
            id, parent, children,
            message: role === null ? null : { author: { role }, content: { content_type: "text", parts: [parte] } },
        });
        const arquivo = join(raiz, "conversations.json");
        writeFileSync(arquivo, JSON.stringify([{
            id: "conv-1", title: "Banco", create_time: 1_765_000_000, update_time: 1_765_003_600, current_node: "c",
            mapping: {
                r: no("r", null, null, "", ["a"]),
                a: no("a", "r", "user", texto, ["b"]),
                b: no("b", "a", "assistant", texto, ["c"]),
                c: no("c", "b", "user", "Fechado, vamos de Postgres.", []),
            },
        }]));
        const importado = rodar(BRAIN, ["importar", "arquivo", arquivo]);
        assert.equal(importado.status, 0, importado.stderr);
        const antes = rodar(BRAIN, ["importar", "pendentes"]).stdout;
        assert.match(antes, /conv-1/);

        claudeFalso('echo "Limite atingido"; exit 1');
        assert.notEqual(script("importar-headless.sh").status, 0);
        assert.equal(saude()["agente-importar"]?.ok, false);
        assert.match(saude()["agente-importar"]?.detail ?? "", /1 falha.*Limite atingido/);
        assert.equal(rodar(BRAIN, ["importar", "pendentes"]).stdout, antes);
    });

    it("claude que não termina vira falha antes de o Orca matar o job", () => {
        projetoComLog("alfa");
        claudeFalso("exec sleep 30");
        process.env["BRAIN_PRAZO_JOB"] = "4";
        try {
            script("agente-headless.sh", "revisao");
        } finally {
            delete process.env["BRAIN_PRAZO_JOB"];
        }
        assert.equal(saude()["agente-revisao"]?.ok, false);
        assert.match(saude()["agente-revisao"]?.detail ?? "", /tempo esgotado/);
    });

    for (const [nome, args, componente] of [
        ["agente-headless.sh", "revisao", "agente-revisao"],
        ["caixa-headless.sh", "", "agente-caixa"],
    ] as const) {
        it(`${nome}: job morto no meio (SIGTERM) nunca fica verde`, () => {
            projetoComLog("alfa");
            writeFileSync(join(vault, "caixa.md"), "# Caixa de entrada\n\n2026-12-25 10:00 • comprar pão\n");
            // O próprio `claude` falso mata o script que o chamou, no meio da chamada.
            claudeFalso('kill -TERM "$ALVO"; sleep 0.3; echo "[]"');
            rodar("bash", ["-c", `export ALVO=$$; exec bash "${join(REPO, "scripts", nome)}" ${args}`]);
            assert.equal(saude()[componente]?.ok, false);
            assert.match(saude()[componente]?.detail ?? "", /interrompid/);
        });
    }

    it("comando recusa status desconhecido", () => {
        const r = rodar(BRAIN, ["saude", "registrar", "x", "talvez"]);
        assert.equal(r.status, 2);
        assert.deepEqual(saude(), {});
    });

    it("detalhe vira uma linha só, sem marcador de comentário que quebre o painel", () => {
        const r = rodar(BRAIN, ["saude", "registrar", "x", "falha", "a\nb <!-- brain:saude:fim --> c"]);
        assert.equal(r.status, 0);
        assert.equal(saude()["x"]?.detail, "a b brain:saude:fim c");
    });
});
