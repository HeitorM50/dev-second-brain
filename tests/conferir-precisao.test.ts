// Mede a precisão das regras do `brain conferir`: de cada 10 achados mostrados, quantos estão certos.
//
// `ajuste.json` serviu para escrever as regras. `novas.json` foi escrito depois, com as regras
// prontas, e é o número que vale: regra por palavra-chave vai bem nas frases que a inspiraram.
// Mudou uma regra por causa de uma frase de `novas.json`? Ela vira ajuste; escreva outras novas.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, before, describe, it } from "node:test";

import { type Contexto, conferirTexto, type Grau, REGRAS, type Regra, regrasLigadas } from "../src/vault/conferir.js";
import { FatosRepo } from "../src/vault/conferir-fatos.js";
import type { Project } from "../src/vault/projects.js";

type Caso = {
    cenario: string;
    frase: string | null;
    espera: { regra: Regra; grau: Grau }[];
    gravado?: string;
    agora?: string;
    ritmo?: number | null;
    status?: Project["status"];
};

const FIXTURES = resolve(import.meta.dirname, "fixtures", "conferir");
const ESTADO_EM = "2026-12-20T12:00:00-03:00";
const PRECISAO_MINIMA = 0.9;
const DISPAROS_MINIMOS = 10;

const casosDe = (nome: string): Caso[] => JSON.parse(readFileSync(join(FIXTURES, `${nome}.json`), "utf-8")) as Caso[];
const linhas = (n: number, texto: string): string => Array.from({ length: n }, (_, i) => `// ${texto} ${i + 1}\n`).join("");

function git(repo: string, args: string[], data?: string): string {
    return execFileSync("git", ["-C", repo, "-c", "user.name=teste", "-c", "user.email=teste@local", "-c", "commit.gpgsign=false", ...args], {
        encoding: "utf-8",
        stdio: ["ignore", "pipe", "ignore"],
        env: { ...process.env, ...(data === undefined ? {} : { GIT_AUTHOR_DATE: data, GIT_COMMITTER_DATE: data }) },
    }).trim();
}

function gravar(repo: string, arquivos: Record<string, string>): void {
    for (const [nome, texto] of Object.entries(arquivos)) {
        mkdirSync(dirname(join(repo, nome)), { recursive: true });
        writeFileSync(join(repo, nome), texto);
    }
}

function commit(repo: string, arquivos: Record<string, string>, data: string): string {
    gravar(repo, arquivos);
    git(repo, ["add", "-A"]);
    git(repo, ["commit", "-q", "-m", "ajuste"], data);
    return git(repo, ["rev-parse", "--short", "HEAD"]);
}

describe("precisão do brain conferir", () => {
    let raiz: string;
    const homeAntes = process.env["HOME"];
    const brainAntes = process.env["BRAIN_HOME"];
    const fatos = new Map<string, FatosRepo>();
    const hashes: Record<string, string> = {};

    /** Todos partem do mesmo repositório: três commits antes do estado e, menos em `antigo`, três depois. */
    function montar(nome: string, opts: { depois?: boolean; remoto?: boolean } = {}): string {
        const repo = join(raiz, "repos", nome);
        mkdirSync(repo, { recursive: true });
        git(repo, ["init", "-q", "-b", "main"]);
        hashes["base"] = commit(repo, {
            ".gitignore": ".env\n",
            "README.md": "# Lab\n",
            "docs/guia.md": linhas(30, "guia"),
            "src/app.ts": linhas(40, "app"),
            "src/embed.ts": linhas(25, "embed"),
            "src/parser.ts": linhas(20, "parser"),
            "src/a/util.ts": linhas(5, "a"),
            "src/b/util.ts": linhas(5, "b"),
            "tests/app.test.ts": "it(\"x\", () => {});\n".repeat(5),
        }, "2026-12-10T10:00:00-03:00");
        git(repo, ["branch", "feat/login"]);
        if (opts.depois !== false) {
            commit(repo, { "src/parser.ts": linhas(21, "parser") }, "2026-12-22T09:00:00-03:00");
            commit(repo, { "src/app.ts": linhas(41, "app") }, "2026-12-22T10:00:00-03:00");
            hashes["enviado"] = commit(repo, { "src/parser.ts": linhas(22, "parser") }, "2026-12-23T10:00:00-03:00");
        }
        if (opts.remoto !== false) {
            const remoto = join(raiz, "remotos", `${nome}.git`);
            execFileSync("git", ["init", "-q", "--bare", remoto]);
            git(repo, ["remote", "add", "origin", remoto]);
            git(repo, ["push", "-q", "-u", "origin", "main", "feat/login"]);
        }
        fatos.set(nome, new FatosRepo(repo));
        return repo;
    }

    before(() => {
        raiz = realpathSync(mkdtempSync(join(tmpdir(), "brain-conferir-")));
        process.env["HOME"] = raiz;
        process.env["BRAIN_HOME"] = join(raiz, "vault");

        gravar(montar("limpo"), { ".env": "X=1\n" });
        montar("antigo", { depois: false });
        montar("parado");
        montar("sem-remoto", { remoto: false });
        gravar(montar("sujo"), { "src/embed.ts": "mudou\n", "docs/novo.md": "novo\n" });
        gravar(montar("modificado"), { "README.md": "# Lab mudou\n" });
        git(montar("em-branch"), ["switch", "-q", "-c", "feat/painel"]);

        const aFrente = montar("a-frente");
        hashes["local1"] = commit(aFrente, { "src/app.ts": linhas(42, "app") }, "2026-12-24T10:00:00-03:00");
        hashes["local2"] = commit(aFrente, { "src/app.ts": linhas(43, "app") }, "2026-12-24T11:00:00-03:00");

        const outro = join(raiz, "arvores", "ajuste-login");
        git(montar("worktree"), ["worktree", "add", "-q", "-b", "ajuste-login", outro]);
        gravar(outro, { "src/tela.ts": "tela\n" });
        // O worktree precisa ser mais antigo que o estado para contar.
        utimesSync(join(outro, ".git"), new Date("2026-12-19T10:00:00Z"), new Date("2026-12-19T10:00:00Z"));

        fatos.set("sumiu", new FatosRepo(join(raiz, "repos", "sumiu")));
        fatos.set("disco-fora", new FatosRepo(join(raiz, "disco", "fora")));
    });

    after(() => {
        for (const [nome, valor] of [["HOME", homeAntes], ["BRAIN_HOME", brainAntes]] as const) {
            if (valor === undefined) delete process.env[nome];
            else process.env[nome] = valor;
        }
        rmSync(raiz, { recursive: true, force: true });
    });

    function rodar(caso: Caso, regras: ReadonlySet<Regra>): string[] {
        const repo = fatos.get(caso.cenario);
        assert.ok(repo !== undefined, `cenário desconhecido: ${caso.cenario}`);
        const frase = (caso.frase ?? "Painel pronto.").replace(/\{(\w+)\}/g, (_, nome: string) => hashes[nome] ?? assert.fail(nome));
        // Data e ritmo só importam nos casos que os citam; nos outros, ficam fora da medida.
        const soDaFrase = caso.frase !== null;
        const ctx: Contexto = {
            project: {
                slug: "lab", nome: "Lab", repo: repo.pasta, sincronizar: true,
                status: caso.status ?? "ativo",
                ritmoDias: caso.ritmo ?? Number.POSITIVE_INFINITY,
            },
            fatos: repo,
            outros: [],
            carimbo: new Date(caso.gravado ?? ESTADO_EM),
            gravado: new Date(caso.gravado ?? ESTADO_EM),
            agora: new Date(caso.agora ?? "2026-12-26T12:00:00-03:00"),
            regras: new Set([...regras].filter((r) => r !== "commits-depois" || (!soDaFrase || caso.gravado !== undefined))),
        };
        const pular = caso.frase === null && caso.gravado === undefined ? "commits-depois" : null;
        return conferirTexto(ctx, `## Onde parei\n- ${frase}\n`)
            .filter((a) => a.grau !== "não verificável" && a.regra !== pular)
            .map((a) => `${a.regra}/${a.grau}`);
    }

    type Placar = { disparos: number; certos: number; esperados: number; achados: number; erros: string[] };

    function medir(casos: Caso[]): Map<Regra, Placar> {
        const placares = new Map((Object.keys(REGRAS) as Regra[])
            .map((r): [Regra, Placar] => [r, { disparos: 0, certos: 0, esperados: 0, achados: 0, erros: [] }]));
        for (const caso of casos) {
            const obtido = rodar(caso, regrasLigadas(true));
            const espera = caso.espera.map((e) => `${e.regra}/${e.grau}`);
            for (const item of obtido) {
                const placar = placares.get(item.split("/")[0] as Regra)!;
                placar.disparos++;
                if (espera.includes(item)) placar.certos++;
                else placar.erros.push(`alarme falso: ${item} em [${caso.cenario}] ${caso.frase}`);
            }
            for (const item of espera) {
                const placar = placares.get(item.split("/")[0] as Regra)!;
                placar.esperados++;
                if (obtido.includes(item)) placar.achados++;
                else placar.erros.push(`não pegou: ${item} em [${caso.cenario}] ${caso.frase}`);
            }
        }
        return placares;
    }

    const pct = (parte: number, todo: number): string => (todo === 0 ? "–" : `${Math.round((100 * parte) / todo)}%`);

    it("cada regra ligada acerta 90% ou mais nas frases novas", (t) => {
        const ajuste = medir(casosDe("ajuste"));
        const novas = medir(casosDe("novas"));
        const falhas: string[] = [];
        t.diagnostic("regra: precisão (certos/disparos) e cobertura (pegos/esperados), ajuste | novas");
        const total = { certos: 0, disparos: 0, achados: 0, esperados: 0 };
        for (const regra of Object.keys(REGRAS) as Regra[]) {
            const a = ajuste.get(regra)!;
            const n = novas.get(regra)!;
            const lado = (p: Placar): string =>
                `${pct(p.certos, p.disparos)} (${p.certos}/${p.disparos}) e ${pct(p.achados, p.esperados)} (${p.achados}/${p.esperados})`;
            t.diagnostic(`${regra}${REGRAS[regra] ? "" : " [desligada]"}: ${lado(a)} | ${lado(n)}`);
            [...a.erros.map((e) => `ajuste, ${e}`), ...n.erros.map((e) => `novas, ${e}`)].forEach((e) => t.diagnostic(`  ${e}`));
            if (!REGRAS[regra] || regra === "hash-desconhecido") {
                continue;
            }
            for (const campo of ["certos", "disparos", "achados", "esperados"] as const) {
                total[campo] += n[campo];
            }
            if (n.disparos === 0 || n.certos / n.disparos < PRECISAO_MINIMA) {
                falhas.push(`${regra}: ${n.certos}/${n.disparos} nas frases novas`);
            }
            if (a.disparos + n.disparos < DISPAROS_MINIMOS) {
                falhas.push(`${regra}: só ${a.disparos + n.disparos} disparos, não dá para confiar na medida`);
            }
        }
        t.diagnostic(`regras ligadas, frases novas: precisão ${pct(total.certos, total.disparos)} (${total.certos}/${total.disparos}), `
            + `cobertura ${pct(total.achados, total.esperados)} (${total.achados}/${total.esperados})`);
        assert.deepEqual(falhas, []);
    });
});
