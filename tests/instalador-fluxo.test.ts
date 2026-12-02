// Testes do instalador (scripts/install.sh) e do desinstalador (scripts/desinstalar.sh).
//
// Tudo roda num HOME temporário (`--home`), com `orca`, `rclone`, `ollama`, `claude` e
// `systemctl` FALSOS no PATH. Os falsos só registram o que foi chamado num arquivo de log,
// então cada teste consegue afirmar "isto foi (ou não foi) chamado" sem encostar na máquina real.
//
// Nenhum teste escreve em ~/second-brain nem em ~/.claude reais: o vault de teste fica em
// <HOME temporário>/second-brain.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
    copyFileSync,
    existsSync,
    lstatSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    readlinkSync,
    rmSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";

const REPO_ROOT = resolve(import.meta.dirname, "..");
const INSTALAR = join(REPO_ROOT, "scripts", "install.sh");
const DESINSTALAR = join(REPO_ROOT, "scripts", "desinstalar.sh");

const INICIO = "<!-- dev-second-brain:inicio -->";
const FIM = "<!-- dev-second-brain:fim -->";

/** Cria um executável falso: um script sh que roda `corpo`. */
function criarFalso(dirBin: string, nome: string, corpo: string): void {
    const caminho = join(dirBin, nome);
    writeFileSync(caminho, `#!/bin/sh\n${corpo}\n`, { mode: 0o755 });
}

function instalarFalsos(dirBin: string): void {
    mkdirSync(dirBin, { recursive: true });

    criarFalso(dirBin, "ollama", `echo "ollama $*" >> "$FAKE_LOG"
[ "$1" = "list" ] && printf 'NAME ID SIZE\\n%s\\n' "$FAKE_OLLAMA_MODELS"
exit 0`);

    criarFalso(dirBin, "rclone", `echo "rclone $*" >> "$FAKE_LOG"
[ "$1" = "listremotes" ] && printf '%s\\n' $FAKE_RCLONE_REMOTES
exit 0`);

    criarFalso(dirBin, "claude", `echo "claude $*" >> "$FAKE_LOG"
[ "$1 $2" = "mcp list" ] && printf '%s\\n' "$FAKE_CLAUDE_MCP"
exit 0`);

    criarFalso(dirBin, "systemctl", `echo "systemctl $*" >> "$FAKE_LOG"
case "$*" in
  *is-enabled*) [ -f "$FAKE_STATE/timer-habilitado" ] ;;
  *"enable --now"*) touch "$FAKE_STATE/timer-habilitado" ;;
  *"disable --now"*) rm -f "$FAKE_STATE/timer-habilitado" ;;
esac`);

    // O Orca falso mantém uma "lista de automações" num arquivo, para a idempotência ser testável.
    criarFalso(dirBin, "orca", `echo "orca $1 $2" >> "$FAKE_LOG"
estado="$FAKE_STATE/automacoes"
touch "$estado"
case "$1 $2" in
  "automations list")
    printf '{"result":{"automations":['
    sep=""
    while read -r n; do
      printf '%s{"id":"id-%s","name":"%s"}' "$sep" "$n" "$n"
      sep=","
    done < "$estado"
    printf ']}}\\n' ;;
  "automations create")
    shift 2
    nome=""
    while [ $# -gt 0 ]; do
      if [ "$1" = "--name" ]; then nome="$2"; fi
      shift
    done
    echo "$nome" >> "$estado" ;;
  "automations remove")
    id="\${3#id-}"
    grep -vxF "$id" "$estado" > "$estado.tmp"
    mv "$estado.tmp" "$estado" ;;
esac
exit 0`);
}

/** Foto de uma árvore: caminho relativo → conteúdo (ou alvo do link), para comparar antes/depois. */
function fotografar(raiz: string): Record<string, string> {
    const foto: Record<string, string> = {};
    const andar = (dir: string): void => {
        for (const entrada of readdirSync(dir, { withFileTypes: true })) {
            // .git muda por dentro (índice, cache) sem que nenhum arquivo do usuário mude
            if (entrada.name === ".git") {
                continue;
            }
            const caminho = join(dir, entrada.name);
            const relativo = caminho.slice(raiz.length + 1);
            if (entrada.isSymbolicLink()) {
                foto[relativo] = `-> ${readlinkSync(caminho)}`;
            } else if (entrada.isDirectory()) {
                foto[`${relativo}/`] = "";
                andar(caminho);
            } else {
                foto[relativo] = readFileSync(caminho, "utf-8");
            }
        }
    };
    andar(raiz);
    return foto;
}

function commitsDoVault(vault: string): number {
    const r = spawnSync("git", ["-C", vault, "rev-list", "--count", "HEAD"], { encoding: "utf-8" });
    return Number(r.stdout.trim());
}

function contar(texto: string, trecho: string): number {
    return texto.split(trecho).length - 1;
}

// hooks parecidos com os que o Orca grava: um comando longo em SessionStart e em Stop.
function settingsDoOrca(): Record<string, unknown> {
    const hookOrca = (evento: string): Record<string, unknown> => ({
        matcher: "",
        hooks: [
            {
                type: "command",
                command:
                    `node "/home/teste/.config/orca/agent-hooks/claude-hook.js" --event ${evento} ` +
                    "--agent claude --endpoint http://127.0.0.1:41233/hook --token t0k3n-fake-1234567890",
                timeout: 5,
            },
        ],
    });
    return {
        model: "opus",
        permissions: { allow: ["Bash(ls:*)"], deny: [] },
        hooks: {
            SessionStart: [hookOrca("SessionStart")],
            Stop: [hookOrca("Stop")],
        },
    };
}

describe("instalador", () => {
    let raiz: string;
    let home: string;
    let dirBin: string;
    let dirEstado: string;
    let log: string;
    let env: NodeJS.ProcessEnv;

    beforeEach(() => {
        raiz = mkdtempSync(join(tmpdir(), "brain-instalador-"));
        home = join(raiz, "home");
        dirBin = join(raiz, "bin");
        dirEstado = join(raiz, "estado");
        log = join(raiz, "chamadas.log");
        mkdirSync(home, { recursive: true });
        mkdirSync(dirEstado, { recursive: true });
        writeFileSync(log, "");
        instalarFalsos(dirBin);

        env = { ...process.env };
        delete env["BRAIN_HOME"];
        delete env["BRAIN_AGENTS_PATHS"];
        delete env["BRAIN_AGENTS_MD"];
        Object.assign(env, {
            PATH: `${dirBin}:${process.env["PATH"] ?? ""}`,
            ORCA_BIN: "orca",
            BRAIN_SYSTEMCTL: "systemctl",
            FAKE_LOG: log,
            FAKE_STATE: dirEstado,
            FAKE_OLLAMA_MODELS: "bge-m3:latest abc123 1.2GB",
            FAKE_RCLONE_REMOTES: "dropbox:",
            FAKE_CLAUDE_MCP: "dev-second-brain: node ... - ✔ Connected",
        });
    });

    afterEach(() => {
        rmSync(raiz, { recursive: true, force: true });
    });

    function rodar(
        script: string,
        args: string[],
        extra: NodeJS.ProcessEnv = {},
    ): { status: number | null; saida: string } {
        const r = spawnSync("bash", [script, "--home", home, ...args], {
            cwd: REPO_ROOT,
            env: { ...env, ...extra },
            encoding: "utf-8",
        });
        return { status: r.status, saida: `${r.stdout ?? ""}${r.stderr ?? ""}` };
    }

    const chamadas = (): string => readFileSync(log, "utf-8");
    const settingsPath = (): string => join(home, ".claude", "settings.json");
    const lerSettings = (): Record<string, unknown> =>
        JSON.parse(readFileSync(settingsPath(), "utf-8")) as Record<string, unknown>;

    function escreverSettingsDoOrca(): string {
        mkdirSync(join(home, ".claude"), { recursive: true });
        // 4 espaços de propósito: a mescla precisa respeitar a indentação que já existe.
        const texto = `${JSON.stringify(settingsDoOrca(), null, 4)}\n`;
        writeFileSync(settingsPath(), texto);
        return texto;
    }

    /** Arquivos de instrução globais falsos, para o passo 8 (sem depender do arquivo real do repo). */
    function prepararInstrucoes(): { paths: string; md: string; alvos: string[] } {
        const md = join(raiz, "agents-global.md");
        const paths = join(raiz, "agents-global.paths");
        writeFileSync(md, "## Segundo cérebro\n\nNo início, rode `brain estado`.\n\n");
        const alvos = [
            "~/.codex/AGENTS.md",
            "~/.gemini/GEMINI.md",
            "~/.copilot/copilot-instructions.md",
        ];
        writeFileSync(paths, `# um comentário\n${alvos.join("\n")}\n\n`);
        return { paths, md, alvos: alvos.map((a) => a.replace("~", home)) };
    }

    const instrucoes = (): NodeJS.ProcessEnv => {
        const { paths, md } = prepararInstrucoes();
        return { BRAIN_AGENTS_PATHS: paths, BRAIN_AGENTS_MD: md };
    };

    it("a simulação não altera nada", () => {
        const settingsOriginal = escreverSettingsDoOrca();
        mkdirSync(join(home, ".codex"), { recursive: true });
        writeFileSync(join(home, ".codex", "AGENTS.md"), "# minhas regras\n");
        const antes = fotografar(home);

        const { status, saida } = rodar(INSTALAR, ["--email", "alguem@exemplo.com"], instrucoes());

        assert.equal(status, 0, saida);
        assert.deepEqual(fotografar(home), antes, "a simulação mexeu em arquivos");
        assert.equal(readFileSync(settingsPath(), "utf-8"), settingsOriginal);
        assert.ok(!existsSync(join(home, "second-brain")), "o vault não deveria existir");
        assert.match(saida, /SIMULAÇÃO/);
        assert.match(saida, /\[faria\]/);

        const registro = chamadas();
        assert.doesNotMatch(registro, /orca automations create/);
        assert.doesNotMatch(registro, /systemctl .*daemon-reload/);
        assert.doesNotMatch(registro, /systemctl --user enable/);
    });

    it("avisa quando o modelo bge-m3 não está no ollama, com o comando para instalar", () => {
        const { status, saida } = rodar(INSTALAR, [], { FAKE_OLLAMA_MODELS: "llama3:latest x 1GB" });

        assert.equal(status, 0, saida);
        assert.match(saida, /\[aviso\][^\n]*bge-m3[^\n]*ollama pull bge-m3/);
    });

    it("rejeita e-mail inválido sem tocar em nada", () => {
        const antes = fotografar(home);
        const { status } = rodar(INSTALAR, ["--aplicar", "--email", "isto-nao-e-email"]);

        assert.equal(status, 2);
        assert.deepEqual(fotografar(home), antes);
    });

    it("--aplicar mescla os hooks sem perder os que já existiam (e faz backup)", () => {
        const settingsOriginal = escreverSettingsDoOrca();
        const original = settingsDoOrca() as { hooks: Record<string, unknown[]> };

        const { status, saida } = rodar(INSTALAR, ["--aplicar"], instrucoes());
        assert.equal(status, 0, saida);

        const depois = lerSettings() as { hooks: Record<string, unknown[]>; [k: string]: unknown };

        // tudo o que o Orca tinha continua lá, na mesma posição
        assert.deepEqual(depois.hooks["SessionStart"]?.[0], original.hooks["SessionStart"]?.[0]);
        assert.deepEqual(depois.hooks["Stop"]?.[0], original.hooks["Stop"]?.[0]);
        assert.equal(depois.hooks["Stop"]?.length, 1, "o brain não tem hook de Stop");
        assert.equal(depois["model"], "opus");
        assert.deepEqual(depois["permissions"], { allow: ["Bash(ls:*)"], deny: [] });

        // e o brain foi acrescentado
        const bruto = readFileSync(settingsPath(), "utf-8");
        assert.equal(contar(bruto, `${REPO_ROOT}/bin/brain hook session-start`), 1);
        assert.equal(contar(bruto, `${REPO_ROOT}/bin/brain hook session-end`), 1);
        assert.equal(depois.hooks["SessionStart"]?.length, 2);
        assert.match(bruto, /\n {4}"hooks"/, "a indentação original (4 espaços) deveria ser mantida");

        // backup com o conteúdo original
        const backups = readdirSync(join(home, ".claude")).filter((n) => n.startsWith("settings.json.bak-"));
        assert.equal(backups.length, 1);
        assert.equal(readFileSync(join(home, ".claude", backups[0] ?? ""), "utf-8"), settingsOriginal);
    });

    it("cria o settings.json quando ele ainda não existe", () => {
        const { status, saida } = rodar(INSTALAR, ["--aplicar"], instrucoes());
        assert.equal(status, 0, saida);

        const bruto = readFileSync(settingsPath(), "utf-8");
        assert.equal(contar(bruto, "bin/brain hook session-start"), 1);
        assert.equal(readdirSync(join(home, ".claude")).filter((n) => n.includes(".bak-")).length, 0);
    });

    it("não toca num settings.json inválido", () => {
        mkdirSync(join(home, ".claude"), { recursive: true });
        writeFileSync(settingsPath(), "{ isto não é json");

        const { status, saida } = rodar(INSTALAR, ["--aplicar"], instrucoes());

        assert.equal(status, 0, saida);
        assert.match(saida, /\[aviso\][^\n]*não é um JSON válido/);
        assert.equal(readFileSync(settingsPath(), "utf-8"), "{ isto não é json");
    });

    it("a segunda execução de --aplicar não duplica nada", () => {
        escreverSettingsDoOrca();
        const extra = instrucoes();

        const primeira = rodar(INSTALAR, ["--aplicar", "--email", "alguem@exemplo.com"], extra);
        assert.equal(primeira.status, 0, primeira.saida);
        const depoisDaPrimeira = fotografar(home);
        const commitsAntes = commitsDoVault(join(home, "second-brain"));
        assert.ok(commitsAntes >= 1, "o vault devia ter commits");
        const criadas = readFileSync(join(dirEstado, "automacoes"), "utf-8");
        assert.ok(criadas.includes("brain-painel"), "a primeira execução devia registrar as automações");

        const segunda = rodar(INSTALAR, ["--aplicar", "--email", "alguem@exemplo.com"], extra);
        assert.equal(segunda.status, 0, segunda.saida);

        // nenhum arquivo novo (nem backup), nenhum conteúdo diferente
        assert.deepEqual(fotografar(home), depoisDaPrimeira);
        assert.equal(commitsDoVault(join(home, "second-brain")), commitsAntes, "a migração repetida criou commit");
        // automações não foram registradas de novo
        assert.equal(readFileSync(join(dirEstado, "automacoes"), "utf-8"), criadas);
        // uma só ocorrência de cada coisa
        const bruto = readFileSync(settingsPath(), "utf-8");
        assert.equal(contar(bruto, "bin/brain hook session-start"), 1);
        for (const alvo of prepararInstrucoes().alvos) {
            assert.equal(contar(readFileSync(alvo, "utf-8"), INICIO), 1, alvo);
        }
        assert.equal(contar(chamadas(), "systemctl --user enable --now rclone-sync.timer"), 1);
        assert.match(segunda.saida, /já está igual|já estão|já está habilitado|já está atualizado/);
    });

    it("cria o vault, o link do brain e grava o e-mail só dentro do HOME de teste", () => {
        const { status, saida } = rodar(INSTALAR, ["--aplicar", "--email", "alguem@exemplo.com"], instrucoes());
        assert.equal(status, 0, saida);

        const link = join(home, ".local", "bin", "brain");
        assert.ok(lstatSync(link).isSymbolicLink());
        assert.equal(readlinkSync(link), join(REPO_ROOT, "bin", "brain"));

        const vault = join(home, "second-brain");
        assert.ok(existsSync(join(vault, "Início.md")), "brain init devia criar o painel");
        assert.ok(existsSync(join(vault, "projetos", "dev-second-brain", "projeto.md")), "a migração devia rodar");
        assert.deepEqual(JSON.parse(readFileSync(join(vault, ".brain", "config.json"), "utf-8")), {
            email: "alguem@exemplo.com",
        });

        // o e-mail nunca vai para o repositório
        for (const arquivo of ["README.md", "docs/arquitetura.md", "docs/mvp.md"]) {
            assert.doesNotMatch(readFileSync(join(REPO_ROOT, arquivo), "utf-8"), /alguem@exemplo\.com/);
        }
    });

    it("não troca um link do brain que já aponta para outro lugar", () => {
        mkdirSync(join(home, ".local", "bin"), { recursive: true });
        const outro = join(raiz, "outro-brain");
        writeFileSync(outro, "#!/bin/sh\n");
        const link = join(home, ".local", "bin", "brain");
        spawnSync("ln", ["-s", outro, link]);

        const { status, saida } = rodar(INSTALAR, ["--aplicar"], instrucoes());

        assert.equal(status, 0, saida);
        assert.equal(readlinkSync(link), outro);
        assert.match(saida, /\[aviso\][^\n]*já aponta para/);
    });

    describe("systemd", () => {
        it("copia as unidades e habilita o timer quando o remoto do rclone existe", () => {
            const { status, saida } = rodar(INSTALAR, ["--aplicar"], instrucoes());
            assert.equal(status, 0, saida);

            const unidades = join(home, ".config", "systemd", "user");
            assert.ok(existsSync(join(unidades, "rclone-sync.service")));
            assert.ok(existsSync(join(unidades, "rclone-sync.timer")));
            assert.ok(existsSync(join(home, ".config", "second-brain", "rclone-filtros.txt")));

            const registro = chamadas();
            assert.match(registro, /systemctl --user daemon-reload/);
            assert.match(registro, /systemctl --user enable --now rclone-sync\.timer/);
        });

        it("não habilita o timer sem o remoto do rclone, e aponta o guia do celular", () => {
            const { status, saida } = rodar(INSTALAR, ["--aplicar"], {
                ...instrucoes(),
                FAKE_RCLONE_REMOTES: "outro-remoto:",
            });
            assert.equal(status, 0, saida);

            const registro = chamadas();
            assert.match(registro, /systemctl --user daemon-reload/, "as unidades devem ser carregadas mesmo assim");
            assert.doesNotMatch(registro, /enable/);
            assert.match(saida, /\[pulado: remoto "dropbox" não existe no rclone\][^\n]*docs\/guias\/celular\.md/);
            assert.ok(existsSync(join(home, ".config", "systemd", "user", "rclone-sync.timer")));
        });

        it("respeita o remoto definido em rclone.env", () => {
            mkdirSync(join(home, ".config", "second-brain"), { recursive: true });
            writeFileSync(
                join(home, ".config", "second-brain", "rclone.env"),
                "BRAIN_RCLONE_REMOTE=meuremoto:Apps/remotely-save/second-brain\n",
            );

            const sem = rodar(INSTALAR, ["--aplicar"], { ...instrucoes(), FAKE_RCLONE_REMOTES: "dropbox:" });
            assert.doesNotMatch(chamadas(), /enable/, sem.saida);

            const com = rodar(INSTALAR, ["--aplicar"], { ...instrucoes(), FAKE_RCLONE_REMOTES: "meuremoto:" });
            assert.match(chamadas(), /enable --now rclone-sync\.timer/, com.saida);
        });

        it("sem BRAIN_SYSTEMCTL, o systemd real não é tocado em modo de teste", () => {
            const { status, saida } = rodar(INSTALAR, ["--aplicar"], {
                ...instrucoes(),
                BRAIN_SYSTEMCTL: undefined,
            });

            assert.equal(status, 0, saida);
            assert.match(saida, /\[pulado: --home de teste\] o systemd real não é tocado/);
            assert.doesNotMatch(chamadas(), /systemctl/);
        });
    });

    describe("instruções globais das outras CLIs", () => {
        it("cria, acrescenta e atualiza o bloco entre marcadores sem tocar no resto", () => {
            const { paths, md, alvos } = prepararInstrucoes();
            const [codex, gemini, copilot] = alvos as [string, string, string];

            // codex: não existe (será criado). gemini: existe com texto do usuário. copilot: já tem bloco velho.
            mkdirSync(join(home, ".gemini"), { recursive: true });
            writeFileSync(gemini, "# Minhas regras\n\nSempre responda em português.\n");
            mkdirSync(join(home, ".copilot"), { recursive: true });
            writeFileSync(copilot, `antes\n\n${INICIO}\nTEXTO VELHO\n${FIM}\n\ndepois\n`);

            const extra = { BRAIN_AGENTS_PATHS: paths, BRAIN_AGENTS_MD: md };
            const { status, saida } = rodar(INSTALAR, ["--aplicar"], extra);
            assert.equal(status, 0, saida);

            const novoBloco = `${INICIO}\n## Segundo cérebro\n\nNo início, rode \`brain estado\`.\n${FIM}\n`;

            assert.equal(readFileSync(codex, "utf-8"), novoBloco, "arquivo ausente deve ser criado só com o bloco");

            const g = readFileSync(gemini, "utf-8");
            assert.ok(g.startsWith("# Minhas regras\n\nSempre responda em português.\n"));
            assert.ok(g.endsWith(novoBloco));
            assert.equal(contar(g, INICIO), 1);

            const c = readFileSync(copilot, "utf-8");
            assert.equal(c, `antes\n\n${novoBloco}\ndepois\n`, "só o miolo dos marcadores muda");
            assert.doesNotMatch(c, /TEXTO VELHO/);

            // backups só dos arquivos que já existiam
            const backupsDe = (dir: string): string[] => readdirSync(dir).filter((n) => n.includes(".bak-"));
            assert.equal(backupsDe(join(home, ".gemini")).length, 1);
            assert.equal(backupsDe(join(home, ".copilot")).length, 1);
            assert.equal(backupsDe(join(home, ".codex")).length, 0);

            // texto novo no md → o bloco é atualizado no lugar, sem duplicar
            writeFileSync(md, "## Segundo cérebro\n\nTexto novo.\n");
            const de_novo = rodar(INSTALAR, ["--aplicar"], extra);
            assert.equal(de_novo.status, 0, de_novo.saida);
            const g2 = readFileSync(gemini, "utf-8");
            assert.equal(contar(g2, INICIO), 1);
            assert.match(g2, /Texto novo\./);
            assert.doesNotMatch(g2, /brain estado/);
            assert.ok(g2.startsWith("# Minhas regras\n\nSempre responda em português.\n"));
        });

        it("segue o symlink em vez de trocá-lo por um arquivo", () => {
            const { paths, md, alvos } = prepararInstrucoes();
            const codex = alvos[0] as string;
            const real = join(raiz, "dotfiles", "AGENTS.md");
            mkdirSync(join(raiz, "dotfiles"), { recursive: true });
            writeFileSync(real, "# do dotfiles\n");
            mkdirSync(join(home, ".codex"), { recursive: true });
            spawnSync("ln", ["-s", real, codex]);

            const { status, saida } = rodar(INSTALAR, ["--aplicar"], { BRAIN_AGENTS_PATHS: paths, BRAIN_AGENTS_MD: md });

            assert.equal(status, 0, saida);
            assert.ok(lstatSync(codex).isSymbolicLink(), "o link foi substituído");
            assert.match(readFileSync(real, "utf-8"), new RegExp(INICIO));
        });

        it("pula com aviso se agents-global.paths ainda não existe", () => {
            const { status, saida } = rodar(INSTALAR, ["--aplicar"], {
                BRAIN_AGENTS_PATHS: join(raiz, "nao-existe.paths"),
                BRAIN_AGENTS_MD: join(raiz, "nao-existe.md"),
            });

            assert.equal(status, 0, saida);
            assert.match(saida, /\[aviso\][^\n]*agents-global\.paths[^\n]*ainda não existem/);
        });

        it("não toca num arquivo com marcadores incompletos", () => {
            const { paths, md, alvos } = prepararInstrucoes();
            const codex = alvos[0] as string;
            mkdirSync(join(home, ".codex"), { recursive: true });
            const quebrado = `texto\n${INICIO}\nsem fim\n`;
            writeFileSync(codex, quebrado);

            const { status, saida } = rodar(INSTALAR, ["--aplicar"], { BRAIN_AGENTS_PATHS: paths, BRAIN_AGENTS_MD: md });

            assert.equal(status, 0, saida);
            assert.equal(readFileSync(codex, "utf-8"), quebrado);
            assert.match(saida, /\[aviso\][^\n]*marcadores incompletos/);
        });
    });

    describe("MCP", () => {
        it("confere o registro e imprime o comando quando falta", () => {
            const registrado = rodar(INSTALAR, []);
            assert.match(registrado.saida, /\[ok\] dev-second-brain está registrado/);

            const faltando = rodar(INSTALAR, [], { FAKE_CLAUDE_MCP: "outro-servidor: ok" });
            assert.match(faltando.saida, /\[aviso\][^\n]*claude mcp add -s user dev-second-brain --/);
        });
    });

    describe("desinstalação", () => {
        it("devolve o settings.json ao conteúdo original (menos o brain) e remove só o que o instalador pôs", () => {
            const settingsOriginal = escreverSettingsDoOrca();
            const { paths, md, alvos } = prepararInstrucoes();
            const extra = { BRAIN_AGENTS_PATHS: paths, BRAIN_AGENTS_MD: md };
            const [codex, gemini] = alvos as [string, string, string];
            mkdirSync(join(home, ".gemini"), { recursive: true });
            writeFileSync(gemini, "# Minhas regras\n");

            const inst = rodar(INSTALAR, ["--aplicar", "--email", "alguem@exemplo.com"], extra);
            assert.equal(inst.status, 0, inst.saida);
            assert.notEqual(readFileSync(settingsPath(), "utf-8"), settingsOriginal);

            // simulação da desinstalação não altera nada
            const antes = fotografar(home);
            const sim = rodar(DESINSTALAR, [], extra);
            assert.equal(sim.status, 0, sim.saida);
            assert.deepEqual(fotografar(home), antes, "a simulação da desinstalação mexeu em arquivos");
            assert.match(sim.saida, /\[faria\]/);

            const des = rodar(DESINSTALAR, ["--aplicar"], extra);
            assert.equal(des.status, 0, des.saida);

            // settings.json: mesmo conteúdo do original, sem nenhum comando do brain
            assert.deepEqual(lerSettings(), JSON.parse(settingsOriginal));
            assert.doesNotMatch(readFileSync(settingsPath(), "utf-8"), /bin\/brain/);

            // link, unidades e filtros removidos; timer desligado; automações removidas
            assert.ok(!existsSync(join(home, ".local", "bin", "brain")));
            assert.ok(!existsSync(join(home, ".config", "systemd", "user", "rclone-sync.timer")));
            assert.ok(!existsSync(join(home, ".config", "systemd", "user", "rclone-sync.service")));
            assert.ok(!existsSync(join(home, ".config", "second-brain", "rclone-filtros.txt")));
            assert.match(chamadas(), /systemctl --user disable --now rclone-sync\.timer/);
            assert.equal(readFileSync(join(dirEstado, "automacoes"), "utf-8").trim(), "");

            // instruções: o arquivo que era só nosso some; o do usuário volta ao que era
            assert.ok(!existsSync(codex));
            assert.equal(readFileSync(gemini, "utf-8"), "# Minhas regras\n");

            // dados do vault e e-mail ficam
            assert.ok(existsSync(join(home, "second-brain", "Início.md")));
            assert.ok(existsSync(join(home, "second-brain", "projetos", "dev-second-brain", "projeto.md")));
            assert.ok(existsSync(join(home, "second-brain", ".brain", "config.json")));
        });

        it("não remove o que não é do instalador (link alheio, unidade editada, hook do Orca)", () => {
            const settingsOriginal = escreverSettingsDoOrca();
            const extra = instrucoes();
            rodar(INSTALAR, ["--aplicar"], extra);

            // o usuário editou a unidade e trocou o link
            const unidade = join(home, ".config", "systemd", "user", "rclone-sync.service");
            writeFileSync(unidade, `${readFileSync(unidade, "utf-8")}# editado por mim\n`);
            const link = join(home, ".local", "bin", "brain");
            rmSync(link);
            const outro = join(raiz, "outro-brain");
            writeFileSync(outro, "#!/bin/sh\n");
            spawnSync("ln", ["-s", outro, link]);

            const { status, saida } = rodar(DESINSTALAR, ["--aplicar"], extra);

            assert.equal(status, 0, saida);
            assert.ok(existsSync(unidade), "unidade editada não pode ser removida");
            assert.equal(readlinkSync(link), outro, "link alheio não pode ser removido");
            assert.match(saida, /\[aviso\]/);
            assert.deepEqual(lerSettings(), JSON.parse(settingsOriginal));
        });
    });
    describe("registro de propriedade (instalacao.json)", () => {
        const registroPath = (): string => join(home, ".config", "second-brain", "instalacao.json");
        const lerRegistro = (): Record<string, any> =>
            JSON.parse(readFileSync(registroPath(), "utf-8")) as Record<string, any>;
        const sha = (arquivo: string): string => createHash("sha256").update(readFileSync(arquivo)).digest("hex");
        const backupsDe = (dir: string, prefixo: string): string[] =>
            readdirSync(dir).filter((n) => n.startsWith(`${prefixo}.bak-`));
        const BLOCO = `${INICIO}\n## Segundo cérebro\n\nNo início, rode \`brain estado\`.\n${FIM}\n`;
        const unidades = (): string => join(home, ".config", "systemd", "user");

        it("grava exatamente o que o instalador criou ou alterou", () => {
            const { paths, md, alvos } = prepararInstrucoes();
            const [codex, gemini] = alvos as [string, string, string];
            mkdirSync(join(home, ".gemini"), { recursive: true });
            writeFileSync(gemini, "# Minhas regras\n");
            escreverSettingsDoOrca();

            const { status, saida } = rodar(INSTALAR, ["--aplicar"], { BRAIN_AGENTS_PATHS: paths, BRAIN_AGENTS_MD: md });
            assert.equal(status, 0, saida);
            assert.doesNotMatch(saida, /não consegui atualizar o registro/);

            const reg = lerRegistro();
            assert.equal(reg["versao"], 1);
            assert.deepEqual(reg["link"], {
                caminho: join(home, ".local", "bin", "brain"),
                alvo: join(REPO_ROOT, "bin", "brain"),
            });
            assert.deepEqual(
                reg["hooks"].entradas.map((e: { evento: string }) => e.evento),
                ["SessionStart", "SessionEnd"],
            );
            assert.equal(reg["hooks"].settings, settingsPath());

            const arquivos = reg["arquivos"] as { caminho: string; sha256: string; substituiu: boolean }[];
            assert.equal(arquivos.length, 3, "filtro e as duas unidades");
            for (const a of arquivos) {
                assert.equal(a.sha256, sha(a.caminho), a.caminho);
                assert.equal(a.substituiu, false);
            }

            // O total vem dos próprios scripts (cada tarefa acrescenta o seu em automations.d/),
            // para o teste não quebrar quando surgir uma automação nova.
            const simulacao = spawnSync("bash", [join(REPO_ROOT, "scripts", "automations.sh"), "--dry-run"], {
                cwd: REPO_ROOT,
                env: { ...process.env, ORCA_BIN: "echo" },
                encoding: "utf-8",
            });
            const esperadas = new Set([...simulacao.stdout.matchAll(/--name (brain-[a-z-]+)/g)].map((m) => m[1]));
            assert.ok(esperadas.size > 0, "a simulação das automações não listou nada");
            assert.equal(reg["automacoes"].length, esperadas.size);
            assert.ok(reg["automacoes"].includes("brain-painel"));
            assert.deepEqual(reg["instrucoes"], [
                { caminho: codex, criado: true },
                { caminho: gemini, criado: false },
                { caminho: alvos[2], criado: true },
            ]);
            assert.deepEqual(reg["timer"], { habilitado: true });

            // os backups feitos (settings e gemini) estão listados
            assert.equal(reg["backups"].length, 2);
            for (const b of reg["backups"] as string[]) {
                assert.ok(existsSync(b), b);
            }
        });

        it("a simulação não cria o registro", () => {
            const { status } = rodar(INSTALAR, [], instrucoes());
            assert.equal(status, 0);
            assert.ok(!existsSync(registroPath()));
        });

        it("nunca remove o que já existia antes da instalação", () => {
            // 1) o mesmo link  2) um hook idêntico  3) unidades e filtro idênticos
            // 4) uma automação com o mesmo nome  5) um arquivo que já tinha o bloco
            mkdirSync(join(home, ".local", "bin"), { recursive: true });
            const link = join(home, ".local", "bin", "brain");
            spawnSync("ln", ["-s", join(REPO_ROOT, "bin", "brain"), link]);

            mkdirSync(join(home, ".claude"), { recursive: true });
            const original = settingsDoOrca() as { hooks: Record<string, unknown[]> };
            const jaExistia = {
                hooks: [{ type: "command", command: `${REPO_ROOT}/bin/brain hook session-start`, timeout: 10 }],
            };
            original.hooks["SessionStart"]?.push(jaExistia);
            writeFileSync(settingsPath(), `${JSON.stringify(original, null, 2)}\n`);

            mkdirSync(unidades(), { recursive: true });
            mkdirSync(join(home, ".config", "second-brain"), { recursive: true });
            copyFileSync(join(REPO_ROOT, "scripts", "install", "rclone-sync.service"), join(unidades(), "rclone-sync.service"));
            copyFileSync(join(REPO_ROOT, "scripts", "install", "rclone-sync.timer"), join(unidades(), "rclone-sync.timer"));
            copyFileSync(
                join(REPO_ROOT, "scripts", "install", "rclone-filtros.txt"),
                join(home, ".config", "second-brain", "rclone-filtros.txt"),
            );

            writeFileSync(join(dirEstado, "automacoes"), "brain-painel\n");

            const { paths, md, alvos } = prepararInstrucoes();
            const codex = alvos[0] as string;
            mkdirSync(join(home, ".codex"), { recursive: true });
            const comBloco = `# meu codex\n\n${BLOCO}`;
            writeFileSync(codex, comBloco);
            const extra = { BRAIN_AGENTS_PATHS: paths, BRAIN_AGENTS_MD: md };

            const inst = rodar(INSTALAR, ["--aplicar"], extra);
            assert.equal(inst.status, 0, inst.saida);

            // o registro só tem o que era novo
            const reg = lerRegistro();
            assert.equal(reg["link"], undefined);
            assert.deepEqual(reg["hooks"].entradas.map((e: { evento: string }) => e.evento), ["SessionEnd"]);
            assert.equal(reg["arquivos"], undefined);
            assert.ok(!reg["automacoes"].includes("brain-painel"));
            // todas as automações dos scripts, menos a brain-painel, que já existia
            const simulacao = spawnSync("bash", [join(REPO_ROOT, "scripts", "automations.sh"), "--dry-run"], {
                cwd: REPO_ROOT,
                env: { ...process.env, ORCA_BIN: "echo" },
                encoding: "utf-8",
            });
            const total = new Set([...simulacao.stdout.matchAll(/--name (brain-[a-z-]+)/g)].map((m) => m[1])).size;
            assert.ok(total > 1, "a simulação das automações não listou nada");
            assert.equal(reg["automacoes"].length, total - 1);
            assert.ok(!(reg["instrucoes"] as { caminho: string }[]).some((i) => i.caminho === codex));

            const des = rodar(DESINSTALAR, ["--aplicar"], extra);
            assert.equal(des.status, 0, des.saida);

            assert.ok(lstatSync(link).isSymbolicLink(), "o link que já existia foi removido");
            const settingsDepois = lerSettings() as { hooks: Record<string, unknown[]> };
            assert.deepEqual(settingsDepois.hooks["SessionStart"], original.hooks["SessionStart"]);
            assert.equal(settingsDepois.hooks["SessionEnd"], undefined);
            for (const u of ["rclone-sync.service", "rclone-sync.timer"]) {
                assert.ok(existsSync(join(unidades(), u)), `${u} já existia e foi removida`);
            }
            assert.ok(existsSync(join(home, ".config", "second-brain", "rclone-filtros.txt")));
            assert.equal(
                readFileSync(join(dirEstado, "automacoes"), "utf-8").trim(),
                "brain-painel",
                "só a automação preexistente deve sobrar",
            );
            assert.equal(readFileSync(codex, "utf-8"), comBloco, "o arquivo que já tinha o bloco foi alterado");
            // o timer foi habilitado pelo instalador, então ele (e só ele) é desligado
            assert.match(chamadas(), /disable --now rclone-sync\.timer/);
        });

        it("faz backup antes de apagar qualquer arquivo", () => {
            const { paths, md, alvos } = prepararInstrucoes();
            const extra = { BRAIN_AGENTS_PATHS: paths, BRAIN_AGENTS_MD: md };
            rodar(INSTALAR, ["--aplicar"], extra);
            const link = join(home, ".local", "bin", "brain");
            const unidade = join(unidades(), "rclone-sync.service");
            const conteudoUnidade = readFileSync(unidade, "utf-8");
            const codex = alvos[0] as string;
            const conteudoCodex = readFileSync(codex, "utf-8");

            const des = rodar(DESINSTALAR, ["--aplicar"], extra);
            assert.equal(des.status, 0, des.saida);

            assert.ok(!existsSync(unidade) && !existsSync(link) && !existsSync(codex));
            const bakUnidade = backupsDe(unidades(), "rclone-sync.service");
            assert.equal(bakUnidade.length, 1);
            assert.equal(readFileSync(join(unidades(), bakUnidade[0] ?? ""), "utf-8"), conteudoUnidade);
            assert.equal(backupsDe(join(home, ".codex"), "AGENTS.md").length, 1);
            const bakCodex = backupsDe(join(home, ".codex"), "AGENTS.md")[0] ?? "";
            assert.equal(readFileSync(join(home, ".codex", bakCodex), "utf-8"), conteudoCodex);
            assert.equal(backupsDe(join(home, ".local", "bin"), "brain").length, 1, "o link também é guardado");
            assert.ok(backupsDe(join(home, ".config", "systemd", "user"), "rclone-sync.timer").length === 1);

            // nada sobrou no registro: ele mesmo vira backup, não é apagado
            assert.ok(!existsSync(registroPath()));
            assert.equal(backupsDe(join(home, ".config", "second-brain"), "instalacao.json").length, 1);
        });

        it("sem registro, a desinstalação só lista e não remove nada", () => {
            const extra = instrucoes();
            rodar(INSTALAR, ["--aplicar"], extra);
            rmSync(registroPath());
            const antes = fotografar(home);
            const estadoAntes = readFileSync(join(dirEstado, "automacoes"), "utf-8");

            const des = rodar(DESINSTALAR, ["--aplicar"], extra);

            assert.equal(des.status, 0, des.saida);
            assert.deepEqual(fotografar(home), antes, "removeu ou criou arquivo sem registro");
            assert.equal(readFileSync(join(dirEstado, "automacoes"), "utf-8"), estadoAntes);
            assert.match(des.saida, /\[aviso\] não achei o registro de instalação/);
            assert.match(des.saida, /\[faria\]/);
            assert.match(des.saida, /SEM REGISTRO: nada foi removido/);
            assert.doesNotMatch(chamadas(), /disable|automations remove/);
        });

        it("não remove uma unidade editada depois da instalação (hash diferente)", () => {
            const extra = instrucoes();
            rodar(INSTALAR, ["--aplicar"], extra);
            const unidade = join(unidades(), "rclone-sync.timer");
            writeFileSync(unidade, `${readFileSync(unidade, "utf-8")}# editado\n`);

            const des = rodar(DESINSTALAR, ["--aplicar"], extra);

            assert.equal(des.status, 0, des.saida);
            assert.ok(existsSync(unidade));
            assert.match(des.saida, /\[aviso\][^\n]*rclone-sync\.timer foi editado/);
            // a que não foi editada saiu; a editada continua registrada para uma próxima vez
            assert.ok(!existsSync(join(unidades(), "rclone-sync.service")));
            assert.deepEqual(
                (lerRegistro()["arquivos"] as { caminho: string }[]).map((a) => a.caminho),
                [unidade],
            );
        });
    });
});
