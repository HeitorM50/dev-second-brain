import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";

const REPO = resolve(import.meta.dirname, "..");
const JOBS = join(REPO, "scripts", "jobs.sh");
let raiz: string;
let env: NodeJS.ProcessEnv;

function falso(nome: string, corpo: string): string {
    const caminho = join(raiz, nome);
    writeFileSync(caminho, `#!/usr/bin/env bash\n${corpo}\n`);
    chmodSync(caminho, 0o755);
    return caminho;
}
const rodar = (...args: string[]) => spawnSync("bash", [JOBS, ...args], { encoding: "utf-8", env });
const chamadas = (): string[] => existsSync(join(raiz, "log")) ? readFileSync(join(raiz, "log"), "utf-8").trim().split("\n") : [];
const job = (corpo: string): void => writeFileSync(join(raiz, "jobs", "teste.job"), `descricao="Teste"\nhorario="*-*-* 07:00"\n${corpo}\n`);

beforeEach(() => {
    raiz = mkdtempSync(join(tmpdir(), "brain-jobs-"));
    mkdirSync(join(raiz, "jobs")); mkdirSync(join(raiz, ".brain"));
    writeFileSync(join(raiz, "ligado"), "");
    env = {
        ...process.env, BRAIN_HOME: raiz, XDG_RUNTIME_DIR: raiz, BRAIN_JOBS_DIR: join(raiz, "jobs"), BRAIN_UNIT_DIR: join(raiz, "unidades"),
        BRAIN_BIN: falso("brain", `echo "brain $*" >> "${raiz}/log"; [ "$1" != quebra ] || { echo "Error: x" >&2; exit 1; }; [ "$1" != nada ] || exit 1; [ "$1" != erro3 ] || { echo "Erro: x" >&2; exit 3; }`),
        BRAIN_SYSTEMCTL: falso("systemctl", `echo "systemctl $*" >> "${raiz}/log"; case "$*" in *" start "*) [ ! -e "${raiz}/prova-falha" ];; *enable*) [ ! -e "${raiz}/timer-falha" ];; esac`),
        ORCA_BIN: falso("orca-falso", `echo "orca $*" >> "${raiz}/log"
[ ! -e "${raiz}/orca-fechado" ] || exit 1
case "$2" in
  list) e=false; [ -e "${raiz}/ligado" ] && e=true; echo '{"result":{"automations":[{"id":"a1","name":"brain-teste","enabled":'$e'},{"id":"b","name":"outra","enabled":true}]}}';;
  edit) [ "$4" = --disabled ] && rm -f "${raiz}/ligado" || touch "${raiz}/ligado";;
esac`),
    };
    job(`job() { "$BRAIN" painel; }`);
});
afterEach(() => rmSync(raiz, { recursive: true, force: true }));

describe("trocar um job do Orca pelo systemd", () => {
    it("prova, desliga no Orca e só então liga o timer, sem apagar nada", () => {
        const r = rodar("trocar", "teste");
        assert.equal(r.status, 0, r.stderr);
        const passos = chamadas().filter((l) => / start | edit | enable /.test(l));
        assert.deepEqual(passos, ["systemctl --user start brain-teste.service", "orca automations edit a1 --disabled", "systemctl --user enable --now brain-teste.timer"]);
        assert.ok(!chamadas().some((l) => l.includes("remove")));
    });

    it("prova falhou ou Orca fechado: o job do Orca segue ligado e o timer não", () => {
        for (const problema of ["prova-falha", "orca-fechado"]) {
            writeFileSync(join(raiz, problema), "");
            assert.equal(rodar("trocar", "teste").status, 1, problema);
            assert.ok(existsSync(join(raiz, "ligado")));
            assert.ok(!chamadas().some((l) => l.includes("enable")));
            rmSync(join(raiz, problema));
        }
    });

    it("timer não ligou: o do Orca volta", () => {
        writeFileSync(join(raiz, "timer-falha"), "");
        assert.equal(rodar("trocar", "teste").status, 1);
        assert.ok(existsSync(join(raiz, "ligado")));
    });

    it("não sobrescreve nem remove unidade de outra pessoa", () => {
        mkdirSync(join(raiz, "unidades"));
        for (const x of ["service", "timer"]) writeFileSync(join(raiz, "unidades", `brain-teste.${x}`), "minha");
        assert.equal(rodar("instalar", "teste").status, 1);
        rodar("remover");
        assert.equal(readFileSync(join(raiz, "unidades", "brain-teste.timer"), "utf-8"), "minha");
    });

    it("remover apaga as unidades que criou", () => {
        rodar("instalar"); assert.equal(readdirSync(join(raiz, "unidades")).length, 2);
        assert.equal(rodar("remover").status, 0);
        assert.deepEqual(readdirSync(join(raiz, "unidades")), []);
    });
});

describe("rodar um job", () => {
    it("sem novidade termina bem; erro do brain termina mal", () => {
        job(`job() { se_houver nada; "$BRAIN" nunca; }`);
        assert.equal(rodar("rodar", "teste").status, 0);
        assert.ok(!chamadas().includes("brain nunca"));
        job(`job() { se_houver quebra; "$BRAIN" nunca; }`);
        assert.equal(rodar("rodar", "teste").status, 1);
        assert.ok(!chamadas().includes("brain nunca"));
        job(`job() { se_houver tem; "$BRAIN" segue; }`);
        assert.equal(rodar("rodar", "teste").status, 0);
        assert.ok(chamadas().includes("brain segue"));
    });

    it("o brain de verdade devolve 3 quando quebra, e o job falha", () => {
        mkdirSync(join(raiz, "projetos"), { mode: 0o000 });
        env["BRAIN_BIN"] = join(REPO, "bin", "brain");
        const falhas: string[] = [];
        for (const cmd of ["revisar tem-novidade", "progresso precisa", "estado precisa"]) {
            job(`job() { se_houver ${cmd}; }`);
            const r = rodar("rodar", "teste");
            falhas.push(`${cmd} ${r.status}`);
        }
        chmodSync(join(raiz, "projetos"), 0o755);
        assert.deepEqual(falhas, ["revisar tem-novidade 3", "progresso precisa 3", "estado precisa 3"]);
    });

    it("o resumo não sai fora de hora", () => {
        env["BRAIN_JOBS_DIR"] = join(REPO, "scripts", "jobs.d");
        env["PATH"] = `${raiz}:${process.env["PATH"]}`;
        for (const [hora, envia] of [["08", false], ["19", true]] as const) {
            falso("date", `[ "$1" = +%H ] && echo ${hora} || exec /usr/bin/date "$@"`);
            assert.equal(rodar("rodar", "resumo").status, 0);
            assert.equal(chamadas().some((l) => l.includes("resumo --enviar")), envia, hora);
        }
    });

    it("passou do limite: é encerrado com erro", () => {
        job(`limite=1\njob() { sleep 20; }`);
        const inicio = Date.now();
        assert.equal(rodar("rodar", "teste").status, 124);
        assert.ok(Date.now() - inicio < 8_000);
    });

    it("job morto pelo systemd aparece na Saúde, e o sucesso seguinte limpa", () => {
        env["SERVICE_RESULT"] = "oom-kill";
        rodar("fim", "teste");
        assert.match(chamadas().at(-1) ?? "", /saude registrar job-teste falha oom-kill/);
        env["SERVICE_RESULT"] = "success";
        const antes = chamadas().length;
        rodar("fim", "teste");
        assert.equal(chamadas().length, antes, "sem falha anterior, não registra nada");
        writeFileSync(join(raiz, ".brain", "saude.json"), JSON.stringify({ "job-teste": { ok: false } }));
        rodar("fim", "teste");
        assert.match(chamadas().at(-1) ?? "", /saude registrar job-teste ok/);
    });
});

describe("os jobs do repo", () => {
    const temAnalyze = spawnSync("systemd-analyze", ["--version"]).status === 0;
    it("têm unidades que o systemd aceita", { skip: temAnalyze ? false : "sem systemd-analyze" }, () => {
        env["BRAIN_JOBS_DIR"] = join(REPO, "scripts", "jobs.d");
        const r = rodar("instalar");
        assert.equal(r.status, 0, r.stderr);
        const dir = join(raiz, "unidades");
        const arquivos = readdirSync(dir);
        assert.equal(arquivos.length, 2 * readdirSync(join(REPO, "scripts", "jobs.d")).length);
        for (const t of arquivos.filter((a) => a.endsWith(".timer"))) {
            const quando = /OnCalendar=(.+)/.exec(readFileSync(join(dir, t), "utf-8"))?.[1] ?? "";
            assert.equal(spawnSync("systemd-analyze", ["calendar", quando]).status, 0, `${t}: ${quando}`);
        }
        const v = spawnSync("systemd-analyze", ["verify", "--user", ...arquivos.map((a) => join(dir, a))], { encoding: "utf-8" });
        assert.doesNotMatch(v.stderr, /brain-.*(Unknown|Failed|Invalid|ignoring)/i);
    });
});
