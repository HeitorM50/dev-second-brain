// O servidor local precisa responder enquanto a CLI espera pelo Gemini.
// execFile assíncrono mantém o laço de eventos livre durante a chamada.
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import {
    existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { promisify } from "node:util";

const executar = promisify(execFile);
const brain = join(import.meta.dirname, "..", "bin", "brain");
const chave = "chave-falsa-do-teste";
const dados = {
    resumo: "Dica de animação.",
    transcricao: "Watch this.",
    texto_na_tela: ["Início", "Fim"],
    visual: "A caixa desliza para cima.",
};
const bloco = `<!-- brain:analise -->
## Resumo

Dica de animação.

## Transcrição

Watch this.

## Texto na tela

- Início
- Fim

## O que é mostrado

A caixa desliza para cima.
<!-- /brain:analise -->`;

describe("brain reels analisar", () => {
    let raiz: string;
    let vault: string;
    let env: NodeJS.ProcessEnv;
    let servidor: Server;
    let resposta: string;
    let http: number;
    let aoReceber: (() => void) | undefined;
    let chamadas: { url: string; chave: unknown; corpo: string; trava: boolean }[];

    function ler(arquivo: string) {
        return readFileSync(join(vault, arquivo), "utf-8");
    }

    function estado() {
        return JSON.parse(ler(".brain/reels.json"));
    }

    function saude() {
        return JSON.parse(ler(".brain/saude.json"))["reels-analise"];
    }

    function salvarEstado(itens: object) {
        writeFileSync(join(vault, ".brain/reels.json"), JSON.stringify(itens));
    }

    function criarNota(codigo: string, link = true) {
        const url = `https://www.instagram.com/reel/${codigo}/`;
        const nota = `reels/2026-12-16-${codigo}.md`;
        const texto = `---\ntipo: reel\nurl: ${url}\nlegenda: indisponivel\n---\n# Reel ${codigo}\n\n## Legenda\n\n`;
        writeFileSync(join(vault, nota), texto + (link ? `[Abrir no Instagram](${url})\n` : ""));
        salvarEstado({
            ...estado(),
            [codigo]: {
                nota, arquivoOrigem: "reels/origem.md", importadoEm: env.BRAIN_AGORA,
                legenda: "indisponivel", tentativas: 5,
            },
        });
        return nota;
    }

    beforeEach(async () => {
        raiz = mkdtempSync(join(tmpdir(), "brain-analise-"));
        vault = join(raiz, "vault");
        mkdirSync(join(vault, ".brain"), { recursive: true });
        mkdirSync(join(vault, "reels"));
        salvarEstado({});
        const bin = join(raiz, "yt-dlp-falso");
        writeFileSync(bin, `#!/bin/sh
printf '%s\\n' "$*" >> "$PWD/downloads"
[ "$4" = "-o" ] || exit 1
[ -d "$BRAIN_HOME/.brain/locks/reels" ] || exit 2
if [ "$GRANDE" = 1 ]; then
    truncate -s 20971521 "$5"
else
    printf mp4 > "$5"
fi
`, { mode: 0o755 });
        chamadas = [];
        resposta = JSON.stringify(dados);
        http = 200;
        aoReceber = undefined;
        servidor = createServer(async (req, res) => {
            let corpo = "";
            for await (const parte of req) corpo += parte;
            chamadas.push({
                url: req.url!, chave: req.headers["x-goog-api-key"], corpo,
                trava: existsSync(join(vault, ".brain/locks/reels")),
            });
            aoReceber?.();
            res.writeHead(http, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: resposta }] } }] }));
        });
        await new Promise<void>(resolve => servidor.listen(0, "127.0.0.1", resolve));
        const endereco = servidor.address();
        assert.ok(endereco && typeof endereco !== "string");
        env = {
            ...process.env, HOME: raiz, TMPDIR: raiz, BRAIN_HOME: vault, BRAIN_YTDLP_BIN: bin,
            GEMINI_API_KEY: chave, BRAIN_GEMINI_BASE_URL: `http://127.0.0.1:${endereco.port}`,
            BRAIN_AGORA: "2026-12-16T18:00:00.000Z", BRAIN_GEMINI_MODEL: "", GRANDE: "0",
        };
    });

    afterEach(async () => {
        await new Promise<void>(resolve => servidor.close(() => resolve()));
        rmSync(raiz, { recursive: true, force: true });
    });

    async function analisar(...args: string[]) {
        const res = await executar(brain, ["reels", "analisar", ...args], { cwd: raiz, env });
        assert.ok(!readdirSync(raiz).some(nome => nome.startsWith("brain-reel-")));
        assert.ok(!existsSync(join(vault, ".brain/locks/reels")));
        assert.ok(!(res.stdout + res.stderr + ler(".brain/saude.json")).includes(chave));
        return res;
    }

    it("analisa uma nota antiga sem legenda, mantém a trava e preserva edições durante o envio", async () => {
        const nota = criarNota("ABC");
        const antes = ler(nota) + "\nAnotação feita durante o envio.\n";
        aoReceber = () => writeFileSync(join(vault, nota), antes);
        await analisar();
        assert.equal(ler(nota), antes.replace("[Abrir", bloco + "\n\n[Abrir"));
        assert.deepEqual(estado().ABC.analise, { status: "ok", tentativas: 1 });
        assert.equal(saude().ok, true);
        const commit = execFileSync("git", ["log", "-1", "--format=%s"], { cwd: vault, encoding: "utf-8" });
        assert.equal(commit.trim(), "reels: analisa 1 nota(s)");
        const chamada = chamadas[0]!;
        assert.equal(chamada.trava, true);
        assert.equal(chamada.chave, chave);
        assert.equal(chamada.url, "/v1beta/models/gemini-3.8-flash:generateContent");
        const { contents, generationConfig } = JSON.parse(chamada.corpo);
        assert.deepEqual(contents[0].parts[0].inline_data, { mime_type: "video/mp4", data: "bXA0" });
        assert.equal(generationConfig.responseMimeType, "application/json");
        assert.equal(generationConfig.responseSchema.properties.texto_na_tela.type, "ARRAY");
        assert.deepEqual(generationConfig.responseSchema.required.sort(), Object.keys(dados).sort());
        await analisar();
        assert.equal(chamadas.length, 1);
    });

    it("substitui apenas o bloco, omite seções vazias e aceita chave em arquivo e modelo configurado", async () => {
        const nota = criarNota("ABC", false);
        delete env.GEMINI_API_KEY;
        env.BRAIN_GEMINI_MODEL = "modelo-teste";
        mkdirSync(join(raiz, ".config/second-brain"), { recursive: true });
        writeFileSync(join(raiz, ".config/second-brain/gemini.env"), `# local\nGEMINI_API_KEY=${chave}\n`);
        await analisar();
        assert.ok(ler(nota).endsWith(bloco + "\n"));
        assert.equal(chamadas[0]?.chave, chave);
        assert.equal(chamadas[0]?.url, "/v1beta/models/modelo-teste:generateContent");
        const anotada = ler(nota).replace(bloco, "Antes\n" + bloco + "\nDepois\n").replaceAll("\n", "\r\n");
        writeFileSync(join(vault, nota), anotada);
        const itens = estado();
        delete itens.ABC.analise;
        salvarEstado(itens);
        resposta = JSON.stringify({ resumo: "Novo", transcricao: "", texto_na_tela: [], visual: " " });
        await analisar();
        assert.equal(ler(nota), anotada.replace(bloco.replaceAll("\n", "\r\n"),
            "<!-- brain:analise -->\r\n## Resumo\r\n\r\nNovo\r\n<!-- /brain:analise -->"));
    });

    it("escapa a resposta e limita cada campo, inclusive a lista inteira, em bytes UTF-8", async () => {
        const nota = criarNota("ABC");
        const longo = "[[Nota]] <img> #tag <!-- /brain:analise -->" + "📖".repeat(5000);
        resposta = JSON.stringify({ resumo: longo, transcricao: longo, texto_na_tela: [longo, longo], visual: longo });
        await analisar();
        const md = ler(nota);
        assert.doesNotMatch(md, /\[\[|<img>| #tag|�/);
        assert.equal(md.split("<!-- /brain:analise -->").length, 2);
        const campos = md.split("<!-- brain:analise -->")[1]!.split("\n<!-- /brain:analise -->")[0]!
            .split(/\n## [^\n]+\n\n/).slice(1);
        assert.equal(campos.length, 4);
        for (const campo of campos) {
            const bytes = Buffer.byteLength(campo.trimEnd());
            assert.ok(bytes <= 16384 && bytes > 16380);
        }
    });

    it("espaça falhas de JSON, HTTP e formato e encerra a fila na quarta falha", async () => {
        const nota = criarNota("ABC");
        const antes = ler(nota);
        for (const [i, horas] of [1, 6, 24, 72].entries()) {
            http = i === 1 ? 500 : 200;
            resposta = i < 2 ? chave : JSON.stringify({ ...dados, texto_na_tela: [123] });
            const res = await analisar();
            assert.match(res.stderr, i === 1 ? /HTTP 500/ : /resposta inválida/);
            assert.equal(saude().ok, false);
            assert.equal(ler(nota), antes);
            assert.equal(chamadas.length, i + 1);
            const proxima = new Date(Date.parse(env.BRAIN_AGORA!) + horas * 3_600_000).toISOString();
            assert.deepEqual(estado().ABC.analise, {
                status: i === 3 ? "falhou" : "pendente", tentativas: i + 1, proximaTentativa: proxima,
            });
            if (i === 0) {
                await analisar();
                assert.equal(chamadas.length, 1);
            }
            env.BRAIN_AGORA = proxima;
        }
        await analisar();
        assert.equal(chamadas.length, 4);
    });

    it("sem chave, avisa na Saúde sem baixar, enviar ou gastar tentativa", async () => {
        criarNota("ABC");
        delete env.GEMINI_API_KEY;
        await analisar();
        assert.equal(saude().ok, false);
        assert.match(saude().detail, /sem chave/);
        assert.equal(chamadas.length, 0);
        assert.ok(!existsSync(join(raiz, "downloads")));
        assert.equal(estado().ABC.analise, undefined);
    });

    it("recusa vídeos acima de 20 MB antes do envio e permite recuperar na próxima tentativa", async () => {
        criarNota("ABC");
        env.GRANDE = "1";
        await analisar();
        assert.match(saude().detail, /vídeo grande demais/);
        assert.equal(chamadas.length, 0);
        assert.equal(estado().ABC.analise.tentativas, 1);
        env.BRAIN_AGORA = estado().ABC.analise.proximaTentativa;
        env.GRANDE = "0";
        await analisar();
        assert.deepEqual(estado().ABC.analise, { status: "ok", tentativas: 2 });
    });

    it("preserva uma nota com marcadores ambíguos e continua com o próximo Reel", async () => {
        const nota = criarNota("ABC");
        const antes = ler(nota) + "<!-- brain:analise -->\nAnotação manual\n" + bloco;
        writeFileSync(join(vault, nota), antes);
        const outra = criarNota("DEF");
        const res = await analisar();
        assert.match(res.stderr, /marcadores de análise inválidos/);
        assert.equal(ler(nota), antes);
        assert.equal(estado().ABC.analise.status, "pendente");
        assert.ok(ler(outra).includes(bloco));
        assert.equal(estado().DEF.analise.status, "ok");
    });

    it("limita tentativas pelo --max e pelo padrão de dois, ignorando notas sem registro", async () => {
        for (const codigo of ["A", "B", "C", "D"]) criarNota(codigo);
        const solta = criarNota("E");
        const itens = estado();
        delete itens.E;
        salvarEstado(itens);
        http = 500;
        await analisar("--max", "1");
        assert.equal(chamadas.length, 1);
        http = 200;
        await analisar();
        assert.equal(chamadas.length, 3);
        assert.equal(estado().D.analise, undefined);
        await analisar("--max", "10");
        assert.equal(chamadas.length, 4);
        assert.doesNotMatch(ler(solta), /brain:analise/);
    });
});
