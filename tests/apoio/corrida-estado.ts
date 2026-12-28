// Prova da causa do estado-hash.json quebrado, com processos reais. Fica fora do `npm test`: é uma
// medição, e corrida depende da máquina.
//
//   timeout 600 node --import tsx tests/apoio/corrida-estado.ts [rodadas] [segundos por versão]
//
// Cada rodada repete o caso real: três projetos no arquivo, e dois fins de sessão gravam no mesmo
// instante, um com nome longo e outro com nome curto. Roda o código de antes da trava (lido do git)
// e o atual, e conta JSON quebrado e registro perdido. O resultado parcial vai para um arquivo.

import { execFileSync, fork, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ANTES_DA_TRAVA = "41857a9";
const REPO = resolve(import.meta.dirname, "..", "..");
const SLUGS = ["lastbugofhackathon", "dev-second-brain"];
const ARQUIVOS = ["estado-hash.json", "estado-carimbo.json"];
const ESPERA_MS = 3;

if (process.argv[2] === "--gravar") {
    const [modulo = "", slug = ""] = process.argv.slice(3);
    const { gravarCarimboEstado } = await import(modulo) as { gravarCarimboEstado: (slug: string, quando: Date) => void };
    process.on("message", (hora: number) => {
        while (performance.timeOrigin + performance.now() < hora) { /* os dois largam juntos */ }
        let erro: string | null = null;
        try {
            gravarCarimboEstado(slug, new Date());
        } catch (error) {
            erro = String(error);
        }
        process.send?.(erro);
    });
    process.send?.("pronto");
} else {
    const rodadas = Number(process.argv[2] ?? 2000);
    const segundos = Number(process.argv[3] ?? 25);
    const temp = mkdtempSync(join(tmpdir(), "brain-corrida-"));
    const parcial = join(tmpdir(), "brain-corrida-resultado.json");
    const tudo: Record<string, unknown> = {};
    try {
        const antigo = join(temp, "antigo");
        mkdirSync(antigo);
        writeFileSync(join(antigo, "package.json"), '{ "type": "module" }\n');
        const tar = execFileSync("git", ["-C", REPO, "archive", ANTES_DA_TRAVA, "src"], { maxBuffer: 64 * 1024 * 1024 });
        execFileSync("tar", ["-x", "-C", antigo], { input: tar });
        for (const [versao, raiz] of [[`antes da trava (${ANTES_DA_TRAVA})`, antigo], ["atual", REPO]] as const) {
            tudo[versao] = await medir(join(raiz, "src/vault/estado.ts"), join(temp, versao.slice(0, 5)), rodadas, segundos, (r) => {
                writeFileSync(parcial, `${JSON.stringify({ ...tudo, [versao]: r }, null, 2)}\n`);
            });
        }
        console.log(JSON.stringify(tudo, null, 2));
        console.log(`Resultado gravado em ${parcial}`);
    } finally {
        rmSync(temp, { recursive: true, force: true });
    }
}

function resposta(filho: ChildProcess): Promise<unknown> {
    return new Promise((ok, falha) => {
        const saiu = (codigo: number | null): void => falha(new Error(`processo saiu com ${codigo}`));
        filho.once("exit", saiu);
        filho.once("message", (m) => {
            filho.off("exit", saiu);
            ok(m);
        });
    });
}

async function medir(modulo: string, vault: string, rodadas: number, segundos: number, salvar: (r: object) => void): Promise<object> {
    const interno = join(vault, ".brain");
    mkdirSync(interno, { recursive: true });
    const valor = "0".repeat(64);
    const base = `${JSON.stringify({ "projeto-um": valor, "projeto-dois": valor, "projeto-tres": valor }, null, 2)}\n`;
    const filhos = SLUGS.map((slug) => fork(import.meta.filename, ["--gravar", modulo, slug], {
        cwd: REPO, execArgv: ["--import", "tsx"], env: { ...process.env, BRAIN_HOME: vault },
    }));
    const r = { rodadas: 0, jsonQuebrado: 0, sobraDepoisDoFim: 0, registroPerdido: 0, erros: 0, exemplo: "" };
    try {
        await Promise.all(filhos.map(resposta));
        const limite = Date.now() + segundos * 1000;
        while (r.rodadas < rodadas && Date.now() < limite) {
            for (const nome of ARQUIVOS) writeFileSync(join(interno, nome), base);
            const respostas = filhos.map(resposta);
            const hora = performance.timeOrigin + performance.now() + ESPERA_MS;
            for (const filho of filhos) filho.send(hora);
            r.erros += (await Promise.all(respostas)).filter((e) => e !== null).length;
            r.rodadas++;

            const textos = ARQUIVOS.map((nome) => readFileSync(join(interno, nome), "utf-8"));
            const lidos = textos.map((t) => {
                try {
                    return JSON.parse(t) as Record<string, string>;
                } catch {
                    return null;
                }
            });
            if (lidos.includes(null)) {
                r.jsonQuebrado++;
                const quebrado = textos[lidos.indexOf(null)] ?? "";
                if (quebrado.endsWith("}\n}\n")) {
                    r.sobraDepoisDoFim++;
                    r.exemplo ||= `${Buffer.byteLength(quebrado)} bytes, fim ${JSON.stringify(quebrado.slice(-6))}`;
                }
            } else if (lidos.some((d) => SLUGS.some((slug) => d?.[slug] === undefined))) {
                r.registroPerdido++;
            }
            if (r.rodadas % 100 === 0) salvar(r);
        }
        salvar(r);
        return r;
    } finally {
        for (const filho of filhos) filho.kill();
    }
}
