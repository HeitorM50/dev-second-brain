// Exercita a CLI e o Git do vault temporário. O binário falso registra os
// argumentos para detectar tanto downloads quanto consultas repetidas.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
    existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";

const brain = join(import.meta.dirname, "..", "bin", "brain");
const url = "https://www.instagram.com/reel/ABC_12-z/";
const nome = "2026-12-16-1530-reel.md";
const nota = "reels/2026-12-16-ABC_12-z.md";

describe("brain reels importar", () => {
    let raiz: string;
    let vault: string;
    let clone: string;
    let env: NodeJS.ProcessEnv;

    beforeEach(() => {
        raiz = mkdtempSync(join(tmpdir(), "brain-reels-"));
        vault = join(raiz, "vault");
        clone = join(raiz, "clone");
        mkdirSync(join(clone, "reels"), { recursive: true });
        mkdirSync(join(vault, ".brain"), { recursive: true });
        writeFileSync(join(vault, ".brain/config.json"), JSON.stringify({ inbox: clone }));
        const bin = join(raiz, "yt-dlp-falso");
        writeFileSync(bin, `#!/bin/sh
printf '%s\\n' "$*" >> "$PWD/chamadas"
[ -f "$PWD/resposta" ] || exit 1
cat "$PWD/resposta"
`, { mode: 0o755 });
        env = {
            ...process.env, BRAIN_HOME: vault, BRAIN_YTDLP_BIN: bin, BRAIN_AGORA: "2026-12-16T16:00:00.000Z",
        };
    });

    afterEach(() => rmSync(raiz, { recursive: true, force: true }));

    function executar(...args: string[]) {
        const res = spawnSync(brain, args, { cwd: raiz, env, encoding: "utf-8" });
        assert.equal(res.status, 0, res.stderr);
        return res;
    }

    function importar() {
        return executar("reels", "importar");
    }

    function enviar(conteudo: string, arquivo = nome) {
        writeFileSync(join(clone, "reels", arquivo), conteudo);
    }

    function responder(dados: object) {
        writeFileSync(join(raiz, "resposta"), JSON.stringify(dados));
    }

    function ler(arquivo: string) {
        return readFileSync(join(vault, arquivo), "utf-8");
    }

    function chamadas() {
        return readFileSync(join(raiz, "chamadas"), "utf-8").trim().split("\n");
    }

    it("grava uma nota com URL limpa, autor, comentário e legenda, mantendo a origem intacta", () => {
        const origem = `---\nurl: ${url}?igsh=abc\n---\nMinha ideia\nOutra linha`;
        enviar(origem);
        responder({ description: "Primeira linha\nSegunda linha", uploader: "Ana", title: "Outro título" });
        importar();
        assert.deepEqual(chamadas(), [`-J --skip-download ${url}`]);
        assert.equal(ler(nota), `---
tipo: reel
url: ${url}
autor: Ana
recebido: 2026-12-16 15:30
legenda: ok
tags: [reel]
---
# Primeira linha

> Minha ideia
> Outra linha

## Legenda

Primeira linha
Segunda linha

[Abrir no Instagram](${url})
`);
        assert.equal(readFileSync(join(clone, "reels", nome), "utf-8"), origem);
        const estado = JSON.parse(ler(".brain/reels.json"));
        const item = estado["ABC_12-z"];
        assert.ok(Number.isFinite(Date.parse(item.importadoEm)));
        assert.deepEqual(item, {
            arquivoOrigem: `reels/${nome}`, nota, legenda: "ok", tentativas: 1, importadoEm: item.importadoEm,
        });
        const arquivos = execFileSync("git", ["ls-files"], { cwd: vault, encoding: "utf-8" });
        assert.ok(arquivos.includes(nota));
        assert.ok(!arquivos.includes(".brain/"));
    });

    it("deduplica pelo código entre URLs no corpo, datas e execuções", () => {
        enviar("Lembrar disto\nhttps://instagram.com/p/ABC_12-z/?igsh=teste");
        enviar(url, "2026-12-17-0900-reel.md");
        responder({ description: "Legenda", channel: "Canal" });
        importar();
        const estado = ler(".brain/reels.json");
        importar();
        assert.equal(ler(".brain/reels.json"), estado);
        assert.deepEqual(chamadas(), ["-J --skip-download https://www.instagram.com/p/ABC_12-z/"]);
        assert.deepEqual(readdirSync(join(vault, "reels")), ["2026-12-16-ABC_12-z.md"]);
        assert.match(ler(nota), /autor: Canal/);
        assert.match(ler(nota), /> Lembrar disto\n\n## Legenda/);
        assert.doesNotMatch(ler(nota), /igsh/);
    });

    it("aguarda uma hora para recuperar a legenda e preserva a análise e as anotações", () => {
        enviar("---\nurl: https://instagram.com/reels/ABC_12-z/\n---\n");
        importar();
        assert.match(ler(nota), /legenda: pendente/);
        assert.match(ler(nota), /# Reel ABC_12-z/);
        assert.equal(JSON.parse(ler(".brain/saude.json")).reels.ok, false);
        const estado = JSON.parse(ler(".brain/reels.json"));
        const antes = estado["ABC_12-z"];
        assert.equal(antes.proximaTentativa, "2026-12-16T17:00:00.000Z");
        antes.analise = { status: "ok", tentativas: 1 };
        antes.avaliacao = { status: "ok", tentativas: 1, veredito: "guardar", destino: "nenhum" };
        writeFileSync(join(vault, ".brain/reels.json"), JSON.stringify(estado));
        const extra = "<!-- brain:analise -->\n## Resumo\n\nResumo\n<!-- /brain:analise -->\n\nMinha anotação\n";
        writeFileSync(join(vault, nota), ler(nota).replace("[Abrir", extra + "[Abrir"));
        responder({ description: "Recuperada", uploader: "Ana" });
        env.BRAIN_AGORA = "2026-12-16T16:59:59.999Z";
        importar();
        assert.equal(chamadas().length, 1);
        env.BRAIN_AGORA = antes.proximaTentativa;
        importar();
        const depois = JSON.parse(ler(".brain/reels.json"))["ABC_12-z"];
        delete antes.proximaTentativa;
        assert.deepEqual(depois, { ...antes, tentativas: 2, legenda: "ok" });
        assert.match(ler(nota), /legenda: ok/);
        assert.match(ler(nota), /autor: Ana/);
        assert.match(ler(nota), /# Recuperada/);
        assert.ok(ler(nota).includes("## Legenda\n\nRecuperada\n\n" + extra));
        assert.equal(JSON.parse(ler(".brain/saude.json")).reels.ok, true);
        assert.equal(chamadas().length, 2);
    });

    it("espaça as tentativas e para na quarta falha mesmo com reenvio", () => {
        enviar(url);
        enviar(url, "2026-12-17-1742-reel.md");
        for (const [i, horas] of [1, 6, 24, 72].entries()) {
            importar();
            assert.equal(chamadas().length, i + 1);
            assert.match(ler(nota), i < 3 ? /legenda: pendente/ : /legenda: indisponivel/);
            const item = JSON.parse(ler(".brain/reels.json"))["ABC_12-z"];
            const proxima = new Date(Date.parse(env.BRAIN_AGORA!) + horas * 3_600_000).toISOString();
            assert.equal(item.proximaTentativa, proxima);
            env.BRAIN_AGORA = proxima;
        }
        responder({ description: "Tarde demais" });
        importar();
        assert.equal(chamadas().length, 4);
        const item = JSON.parse(ler(".brain/reels.json"))["ABC_12-z"];
        assert.equal(item.tentativas, 4);
        assert.equal(item.legenda, "indisponivel");
    });

    it("encerra pendências antigas com quatro falhas sem fazer uma quinta consulta", () => {
        enviar(url);
        importar();
        const estado = JSON.parse(ler(".brain/reels.json"));
        estado["ABC_12-z"].tentativas = 4;
        delete estado["ABC_12-z"].proximaTentativa;
        writeFileSync(join(vault, ".brain/reels.json"), JSON.stringify(estado));
        importar();
        assert.equal(chamadas().length, 1);
        assert.match(ler(nota), /legenda: indisponivel/);
        assert.equal(JSON.parse(ler(".brain/reels.json"))["ABC_12-z"].legenda, "indisponivel");
    });

    it("conta arquivos sem URL válida e ainda importa o restante", () => {
        enviar("Sem link", "vazio.md");
        enviar("https://malicioso.instagram.com/reel/ABC/", "dominio.md");
        enviar("https://instagram.com/reel/ABC/extra", "caminho.md");
        enviar(url);
        responder({ description: "Deu certo" });
        const res = importar();
        assert.match(res.stdout, /0 aviso\(s\), 3 ignorado/);
        assert.match(res.stderr, /Ignorado: vazio.md sem URL válida/);
        // O clone nunca apaga arquivos: um ignorado não pode deixar a Saúde vermelha.
        assert.equal(JSON.parse(ler(".brain/saude.json")).reels.ok, true);
        assert.equal(chamadas().length, 1);
        assert.match(ler(nota), /Deu certo/);
    });

    it("ignora reels na caixa e preserva a fonte duet", () => {
        enviar(`${url}\nIsto não é uma pendência`);
        mkdirSync(join(clone, "duet"));
        writeFileSync(join(clone, "duet", nome), "Ler o artigo");
        const { pendentes } = JSON.parse(executar("caixa", "pendentes", "--json").stdout);
        assert.equal(pendentes.length, 1);
        assert.equal(pendentes[0].origem, "duet");
        assert.equal(pendentes[0].texto, "Ler o artigo");
        assert.ok(!existsSync(join(raiz, "chamadas")));
    });

    it("neutraliza links no título e no corpo, protege o YAML e limita a legenda em bytes", () => {
        enviar(url);
        responder({
            description: "[[Nota]] ![a](b) <img>\n" + "📖".repeat(3000),
            uploader: "Fulano\nlegenda: falsa",
        });
        importar();
        const md = ler(nota);
        assert.doesNotMatch(md, /\[\[|!\[|<img>|^legenda: falsa|�/m);
        assert.match(md, /Fulano legenda: falsa/);
        assert.ok(md.includes("Nota"));
        const legenda = md.split("## Legenda\n\n")[1]!.split("\n\n[Abrir")[0]!;
        assert.ok(Buffer.byteLength(legenda) <= 8192);
        assert.ok(Buffer.byteLength(legenda) > 8188);
    });

    it("adota a nota existente quando o estado sumiu, sem apagar anotações", () => {
        enviar(url);
        responder({ description: "Legenda" });
        importar();
        const anotada = ler(nota) + "\nMinha anotação manual\n";
        writeFileSync(join(vault, nota), anotada);
        rmSync(join(vault, ".brain", "reels.json"));
        responder({ description: "Legenda nova" });
        const res = importar();
        assert.match(res.stdout, /1 adotada/);
        assert.equal(ler(nota), anotada);
        assert.equal(JSON.parse(ler(".brain/reels.json"))["ABC_12-z"].legenda, "ok");
    });

    it("aceita 'url: <link>' no corpo sem frontmatter e não cria comentário falso", () => {
        enviar(`url: ${url}?evlk=MWU3==`);
        responder({ description: "Legenda" });
        importar();
        assert.doesNotMatch(ler(nota), /^> /m);
        assert.match(ler(nota), new RegExp(`^url: ${url}$`, "m"));
    });

    it("escapa listas numeradas com a barra antes da pontuação, não do dígito", () => {
        enviar(url);
        responder({ description: "Lista\n1) Primeiro\n10. Décimo" });
        importar();
        const md = ler(nota);
        assert.match(md, /^1\\\) Primeiro$/m);
        assert.match(md, /^10\\\. Décimo$/m);
        assert.doesNotMatch(md, /^\\\d/m);
    });
});
