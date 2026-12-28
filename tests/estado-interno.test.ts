import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
    closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync, writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";

import { readHealth, recordHealth } from "../src/health.js";
import { lerEventosCriados, registrarEventoCriado } from "../src/vault/agenda-concluidas.js";
import { aplicarClassificacoes, itensDaCaixa } from "../src/vault/caixa.js";
import { contextoEstado } from "../src/vault/estado-log.js";
import { conferirInterno, gravarInterno, lerInterno, repararInterno, varrerInterno } from "../src/vault/estado-interno.js";
import { estadoEhDoSistema, gravarCarimboEstado, lerCarimbos } from "../src/vault/estado.js";
import { enfileirarEmail, listarFila, processarResumo } from "../src/vault/fila.js";
import { recuperar } from "../src/vault/json-interno.js";
import { withLockSync } from "../src/vault/lock.js";
import { appendLog } from "../src/vault/log.js";
import { addProject } from "../src/vault/projects.js";
import { aplicarRevisao, proporPropostas } from "../src/vault/revisao.js";
import { verificarRitual } from "../src/vault/ritual.js";

const REPO = resolve(import.meta.dirname, "..");
const BRAIN = join(REPO, "bin", "brain");
const HASH = "a".repeat(64);
const VIZINHOS = { "projeto-numero-um-aa": HASH, "projeto-numero-dois": HASH, "projeto-tres-aaaa": HASH };
const texto = (dados: unknown): string => `${JSON.stringify(dados, null, 2)}\n`;
const LONGO = texto({ ...VIZINHOS, lastbugofhackathon: HASH });
const CURTO = texto({ ...VIZINHOS, "dev-second-brain": HASH });
/** O arquivo real de 26/12: o texto curto gravado por cima do longo. */
const QUEBRADO = `${CURTO}}\n`;

let vault = "";
const antes = process.env["BRAIN_HOME"];
const caminho = (nome: string): string => join(vault, ".brain", nome);
const ler = (nome: string): string => readFileSync(caminho(nome), "utf-8");
const por = (nome: string, conteudo: string | Buffer): void => writeFileSync(caminho(nome), conteudo);
const copias = (): string[] => (existsSync(caminho("corrompidos")) ? readdirSync(caminho("corrompidos")) : []);
const brain = (...args: string[]): { status: number | null; stdout: string; stderr: string } =>
    spawnSync(BRAIN, args, { encoding: "utf-8", env: { ...process.env, BRAIN_HOME: vault } });

function foto(dir = caminho("")): Record<string, string> {
    return Object.fromEntries(readdirSync(dir, { recursive: true, encoding: "utf-8" })
        .map((n) => [n, statSync(join(dir, n)).isDirectory() ? "pasta" : readFileSync(join(dir, n)).toString("base64")]));
}

beforeEach(() => {
    vault = mkdtempSync(join(tmpdir(), "brain-interno-"));
    process.env["BRAIN_HOME"] = vault;
    mkdirSync(caminho("propostas"), { recursive: true });
    mkdirSync(caminho("fila-email"));
});
afterEach(() => {
    rmSync(vault, { recursive: true, force: true });
    if (antes === undefined) delete process.env["BRAIN_HOME"];
    else process.env["BRAIN_HOME"] = antes;
});

describe("a causa: dois processos gravando direto no mesmo arquivo", () => {
    it("o texto curto por cima do longo dá os 373 bytes com uma chave sobrando", () => {
        const [a, b] = [openSync(caminho("x"), "w"), openSync(caminho("x"), "w")];
        writeSync(a, LONGO);
        writeSync(b, CURTO);
        closeSync(a);
        closeSync(b);
        assert.equal(ler("x"), QUEBRADO);
        assert.equal(Buffer.byteLength(QUEBRADO), 373);
        assert.equal(Buffer.byteLength(CURTO), 371);
    });
});

describe("recuperar só o que é certo", () => {
    const r = (t: string | Buffer, raiz: "objeto" | "lista" = "objeto"): ReturnType<typeof recuperar> => recuperar(Buffer.from(t as string), raiz);

    it("JSON completo com sobra: salva tudo e descarta só a sobra", () => {
        assert.deepEqual(r(QUEBRADO), { dados: JSON.parse(CURTO), completo: true, bytesDescartados: 2 });
    });
    it("cortado no meio: a última entrada sai, mesmo parecendo inteira", () => {
        assert.deepEqual(r('{"a":1,"b":{"c":[1,2]},"d":12'), { dados: { a: 1, b: { c: [1, 2] } }, completo: false, bytesDescartados: 7 });
        assert.deepEqual(r('[{"a":1},{"b":2}', "lista").dados, [{ a: 1 }]);
        assert.equal(r('{"a":1').dados, null);
    });
    it("lixo no meio: para antes dele e não aproveita o que vem depois", () => {
        assert.deepEqual(r('{"a":1,"b":x,"c":3,"d":4}').dados, { a: 1 });
    });
    it("vírgula, chave e aspas dentro de texto não confundem", () => {
        assert.deepEqual(r('{"a":"},\\",{","b":"x').dados, { a: '},",{' });
    });
    it("raiz trocada, vazio e bytes inválidos", () => {
        assert.equal(r("[1,2] x").dados, null);
        assert.equal(r("").dados, null);
        const ruim = Buffer.concat([Buffer.from('{"é":1,"b":"'), Buffer.from([0xff]), Buffer.from('","c":3}')]);
        assert.deepEqual(r(ruim), { dados: { "é": 1 }, completo: false, bytesDescartados: ruim.length - 7 });
    });
    it("chave __proto__ é dado, não protótipo", () => {
        const { dados } = r('{"__proto__":{"x":1},"b":2');
        assert.deepEqual(Object.keys(dados ?? {}), ["__proto__"]);
    });
});

describe("políticas de leitura e gravação", () => {
    it("pular: fim de sessão com hash inválido não lança, não apaga e deixa um só aviso", () => {
        por("estado-hash.json", QUEBRADO);
        gravarCarimboEstado("novo", new Date(0));
        const aviso = readHealth()["estado-interno"];
        assert.equal(ler("estado-hash.json"), QUEBRADO);
        assert.equal(lerCarimbos()["novo"], new Date(0).toISOString()); // o arquivo vizinho segue vivo
        assert.equal(estadoEhDoSistema("novo"), false);
        for (let i = 0; i < 5; i++) lerInterno("estado-hash.json");
        assert.deepEqual(readHealth()["estado-interno"], aviso); // mesmo horário: não foi regravado
        assert.equal(aviso?.ok, false);
        assert.match(aviso?.detail ?? "", /estado-hash\.json.*brain saude reparar/);
        assert.doesNotMatch(aviso?.detail ?? "", /Error:/); // `se_houver` de jobs.sh leria como falha
    });

    it("pular vale também para eventos-criados", () => {
        por("eventos-criados.json", '[{"ref":"a"},');
        assert.deepEqual(lerEventosCriados(), []);
        registrarEventoCriado({ ref: "b", titulo: "x", data: "2026-12-28" });
        assert.equal(ler("eventos-criados.json"), '[{"ref":"a"},');
    });

    it("recomeçar: guarda a cópia, grava de novo e a Saúde volta a ok", () => {
        por("progresso.json", "{ quebrado");
        assert.equal(lerInterno("progresso.json"), null);
        assert.equal(readHealth()["estado-interno"]?.ok, false);
        assert.equal(gravarInterno("progresso.json", { a: "1" }), true);
        assert.deepEqual(JSON.parse(ler("progresso.json")), { a: "1" });
        assert.equal(readFileSync(caminho(join("corrompidos", copias()[0] ?? "")), "utf-8"), "{ quebrado");
        assert.equal(readHealth()["estado-interno"]?.ok, true);
    });

    it("cache recomeça sem guardar cópia", () => {
        por("foco.json", "{");
        gravarInterno("foco.json", {});
        assert.deepEqual(copias(), []);
    });

    it("parar: caixa, eventos ou eventos-criados inválidos não criam pendência", () => {
        writeFileSync(join(vault, "caixa.md"), "- comprar pão\n");
        const [item] = itensDaCaixa();
        assert.ok(item);
        for (const nome of ["caixa.json", "eventos.json", "eventos-criados.json"]) {
            por(nome, "{,");
            assert.throws(() => aplicarClassificacoes([{ id: item.id, titulo: "comprar pão", projeto: null }]), /inválido/);
            assert.equal(ler(nome), "{,");
            assert.equal(existsSync(join(vault, "pendencias.md")), false);
            rmSync(caminho(nome));
        }
    });

    it("parar: ritual e revisão lançam em vez de recomeçar", async () => {
        por("ritual.json", "{,");
        assert.throws(() => verificarRitual(), /ritual\.json está inválido/);
        addProject({ slug: "lab", nome: "Lab", repo: vault });
        por("revisao.json", "{,");
        await assert.rejects(proporPropostas("lab", [{ tipo: "decisao", titulo: "T", conteudo: "c" }]), /revisao\.json está inválido/);
        assert.deepEqual(readdirSync(caminho("propostas")), []);
    });

    it("parar: envios inválido bloqueia o envio, mas não o preview", () => {
        enfileirarEmail({ assunto: "a", corpo: "b" });
        por("envios.json", "{,");
        assert.equal(processarResumo().motivo, "preview");
        assert.throws(() => processarResumo({ enviar: true }), /envios\.json está inválido/);
        assert.equal(listarFila().length, 1);
    });

    it("item ilegível da fila de e-mail aparece na Saúde", () => {
        por("fila-email/x.json", "{");
        assert.deepEqual(listarFila(), []);
        assert.match(readHealth()["estado-interno"]?.detail ?? "", /fila-email\/x\.json/);
    });

    it("proposta ilegível continua na fila; depois do reparo, sai com erro", async () => {
        addProject({ slug: "lab", nome: "Lab", repo: vault });
        const { adicionadas } = await proporPropostas("lab", [{ tipo: "decisao", titulo: "Título", conteudo: "c" }]);
        const id = adicionadas[0]?.id ?? "";
        const nome = `propostas/${id}.json`;
        por(nome, ler(nome).slice(0, -10));
        const fila = (): string => readFileSync(join(vault, "revisao-pendente.md"), "utf-8");

        const r1 = aplicarRevisao(new Map([[id, "aprovar"]]));
        assert.match(r1.erros[0] ?? "", /ilegível/);
        assert.ok(fila().includes(id));

        assert.equal(repararInterno(nome).feito, true);
        assert.equal(existsSync(caminho(nome)), false); // metade de uma proposta não vira nota
        assert.equal(copias().length, 1);
        assert.match(aplicarRevisao(new Map([[id, "aprovar"]])).erros[0] ?? "", /não encontrado/);
        assert.ok(!fila().includes(id));
    });
});

describe("Saúde", () => {
    it("saude.json inválido: guarda cópia, aproveita o que se salva e conta onde está", () => {
        recordHealth("ollama", true, "bge-m3");
        const quebrado = `${ler("saude.json")}}\n`;
        por("saude.json", quebrado);
        assert.equal(readHealth()["ollama"]?.ok, true);
        recordHealth("caixa", true);
        const saude = readHealth();
        assert.deepEqual(Object.keys(saude).sort(), ["caixa", "estado-interno", "ollama"]);
        const [copia = ""] = copias();
        assert.ok(saude["estado-interno"]?.detail?.includes(copia));
        assert.equal(ler(join("corrompidos", copia)), quebrado);
    });

    it("conferir sem nada errado não cria arquivo nenhum", () => {
        const f = foto();
        assert.deepEqual(conferirInterno(), []);
        assert.deepEqual(foto(), f);
    });

    it("payload de sessão em andamento não conta; arquivo desconhecido conta", () => {
        por("hook-session-end-1-a.json", "{");
        por("outro.json", "{");
        assert.deepEqual(varrerInterno().map((i) => [i.nome, i.conhecido]), [["outro.json", false]]);
    });
});

describe("brain saude reparar", () => {
    it("sem --confirmar mostra as 4 chaves, sem valores, e não muda nenhum byte", () => {
        por("estado-hash.json", QUEBRADO);
        por("config.json", '{"email":"pessoa@exemplo.com","inbox":"~/x"');
        const f = foto();
        const r = brain("saude", "reparar");
        assert.equal(r.status, 0, r.stderr);
        assert.match(r.stdout, /4 chaves: projeto-numero-um-aa, .*dev-second-brain/);
        assert.match(r.stdout, /brain saude reparar estado-hash\.json --confirmar/);
        assert.match(r.stdout, /Nada foi alterado/);
        assert.ok(!r.stdout.includes("pessoa@") && !r.stdout.includes(HASH));
        assert.deepEqual(foto(), f);
    });

    it("com --confirmar conserta, guarda o original igual e a Saúde volta a ok", () => {
        por("estado-hash.json", QUEBRADO);
        assert.match(brain("saude").stdout, /INVÁLIDO \.brain\/estado-hash\.json/);
        const r = brain("saude", "reparar", "estado-hash.json", "--confirmar");
        assert.equal(r.status, 0, r.stderr);
        assert.equal(ler("estado-hash.json"), CURTO);
        assert.equal(ler(join("corrompidos", copias()[0] ?? "")), QUEBRADO);
        assert.equal(readHealth()["estado-interno"]?.ok, true);
        assert.match(brain("saude", "reparar", "estado-hash.json", "--confirmar").stdout, /Nada a reparar/);
        assert.equal(copias().length, 1);
    });

    it("arquivo vazio: diz que nada se salva e recomeça vazio", () => {
        por("caixa.json", "");
        assert.match(brain("saude", "reparar").stdout, /arquivo vazio[\s\S]*nada; o arquivo recomeça vazio[\s\S]*se perder:/);
        assert.equal(repararInterno("caixa.json").feito, true);
        assert.equal(ler("caixa.json"), "{}\n");
    });

    it("uso errado sai com 2 e não mexe em nada", () => {
        por("outro.json", "{");
        const f = foto();
        for (const args of [["--confirmar"], ["outro.json", "--confirmar"], ["../x.json", "--confirmar"], ["a", "b"], ["--forca"]]) {
            assert.equal(brain("saude", "reparar", ...args).status, 2, args.join(" "));
        }
        assert.deepEqual(foto(), f);
    });

    it("espera a trava de quem grava e desiste se o arquivo já ficou válido", async () => {
        por("estado-hash.json", QUEBRADO);
        let filho: ReturnType<typeof spawn> | undefined;
        withLockSync("estado-registros", () => {
            filho = spawn(BRAIN, ["saude", "reparar", "estado-hash.json", "--confirmar"], { stdio: ["ignore", "pipe", "inherit"] });
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2_000);
            assert.equal(ler("estado-hash.json"), QUEBRADO); // ainda esperando
            por("estado-hash.json", LONGO);
        });
        let saida = "";
        filho?.stdout?.on("data", (d) => (saida += String(d)));
        assert.equal(await new Promise((ok) => filho?.on("close", ok)), 0);
        assert.match(saida, /Nada a reparar/);
        assert.equal(ler("estado-hash.json"), LONGO);
        assert.deepEqual(copias(), []);
    });
});

describe("estado-visto com vários processos", () => {
    it("4 processos não perdem registro", async () => {
        const slugs = [1, 2, 3, 4].flatMap((n) => Array.from({ length: 20 }, (_, i) => `p${n}-${i}`));
        for (const slug of slugs) {
            addProject({ slug, nome: slug, repo: vault });
            appendLog(slug, { titulo: "algo", corpo: "corpo" });
        }
        assert.match(contextoEstado("p1-1"), /LOG NOVO/);
        const codigo = `import { contextoEstado } from ${JSON.stringify(join(REPO, "src/vault/estado-log.ts"))};
            for (let i = 0; i < 20; i++) contextoEstado("p" + process.argv[1] + "-" + i);`;
        const saidas = await Promise.all([1, 2, 3, 4].map((n) => new Promise((pronto) => {
            spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", codigo, String(n)], { cwd: REPO, stdio: "ignore" }).on("exit", pronto);
        })));
        assert.deepEqual(saidas, [0, 0, 0, 0]);
        assert.deepEqual(Object.keys(JSON.parse(ler("estado-visto.json")) as object).sort(), [...slugs].sort());
    });
});
