import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
    appendFileSync,
    chmodSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    rmSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import {
    computePendenciaId,
    formatLocalIsoDate,
    parsePendenciasMarkdown,
} from "../src/vault/pendencias.js";

const REPO_ROOT = resolve(import.meta.dirname, "..");
const BIN_BRAIN = join(REPO_ROOT, "bin", "brain");

type PendenciaJson = {
    id: string;
    texto: string;
    feito: boolean;
    prazo: string | null;
    hora: string | null;
    criadaEm: string | null;
};

type ListarPayload = {
    categorias: Array<{ nome: string; itens: PendenciaJson[] }>;
};

type ProjetoJson = {
    slug: string;
    nome: string;
    status: string;
    repo: string | null;
    ritmo: string | null;
    reuniao: string | null;
};

function runBrain(
    args: string[],
    options: { env: NodeJS.ProcessEnv; input?: string },
): { status: number | null; stdout: string; stderr: string } {
    const res = spawnSync(BIN_BRAIN, args, {
        cwd: REPO_ROOT,
        env: options.env,
        input: options.input,
        encoding: "utf-8",
    });
    return {
        status: res.status,
        stdout: res.stdout ?? "",
        stderr: res.stderr ?? "",
    };
}

function createFakeOrcaEmpty(dir: string): string {
    const binPath = join(dir, "fake-orca.mjs");
    const script = `#!/usr/bin/env node
const args = process.argv.slice(2);
if (args[0] === "calendar" && args[1] === "list") {
    process.stdout.write(JSON.stringify({ ok: true, result: { events: [] } }) + "\\n");
    process.exit(0);
}
if (args[0] === "calendar" && args[1] === "create") {
    process.stdout.write(JSON.stringify({ ok: true, result: { ref: "ev-fake-1" } }) + "\\n");
    process.exit(0);
}
process.exit(2);
`;
    writeFileSync(binPath, script, "utf-8");
    chmodSync(binPath, 0o755);
    return binPath;
}

describe("parser de pendencias.md", () => {
    it("mantém categorias na ordem do arquivo, joga itens fora de seção para Pessoal e desambigua duplicatas", () => {
        const md = [
            "# Pendências",
            "",
            "- [ ] Item solto no topo ➕ 2026-12-01",
            "",
            "## heitor-docs",
            "",
            "- [ ] Revisar artigo (📅 05/12/2026 14:00) ➕ 2026-12-03",
            "- [x] Entregar relatório (📅 01/12/2026) ➕ 2026-11-28 ✅ 2026-12-01",
            "- [ ] Revisar artigo (📅 10/12/2026) ➕ 2026-12-03",
            "",
            "## Pessoal",
            "",
            "- [ ] Pagar conta (📅 2026-12-08)",
            "- [ ] Comprar café (📅 04/12 09:30)",
            "",
            "## Estudos",
            "",
            "- [ ] Ler capítulo 3",
            "",
        ].join("\n");

        const ref = new Date(2026, 11, 3, 10, 0, 0);
        const abertas = parsePendenciasMarkdown(md, { todas: false, referencia: ref });
        const todas = parsePendenciasMarkdown(md, { todas: true, referencia: ref });

        assert.deepEqual(
            abertas.map((c) => c.nome),
            ["Pessoal", "heitor-docs", "Estudos"],
        );

        // Itens antes de ## e itens em ## Pessoal ficam juntos em Pessoal
        const pessoal = abertas[0];
        assert.ok(pessoal !== undefined);
        assert.equal(pessoal.itens.length, 3);
        assert.deepEqual(pessoal.itens[0], {
            id: computePendenciaId("Pessoal", "Item solto no topo", 0),
            texto: "Item solto no topo",
            feito: false,
            prazo: null,
            hora: null,
            criadaEm: "2026-12-01",
        });
        assert.equal(pessoal.itens[1]?.prazo, "2026-12-08");
        assert.equal(pessoal.itens[1]?.hora, null);
        assert.equal(pessoal.itens[1]?.criadaEm, null);
        assert.equal(pessoal.itens[2]?.prazo, "2026-12-04");
        assert.equal(pessoal.itens[2]?.hora, "09:30");

        // Duplicata em heitor-docs recebe ID distinto e estável entre listar e --todas
        const icAbertas = abertas[1];
        const icTodas = todas[1];
        assert.ok(icAbertas !== undefined && icTodas !== undefined);
        assert.equal(icAbertas.itens.length, 2);
        assert.equal(icTodas.itens.length, 3);

        assert.match(icAbertas.itens[0]?.id ?? "", /^[0-9a-f]{16}$/);
        assert.match(icAbertas.itens[1]?.id ?? "", /^[0-9a-f]{16}$/);
        assert.notEqual(icAbertas.itens[0]?.id, icAbertas.itens[1]?.id);
        assert.equal(icAbertas.itens[0]?.id, icTodas.itens[0]?.id);
        assert.equal(icAbertas.itens[1]?.id, icTodas.itens[2]?.id);

        // Item concluído aparece em --todas com texto limpo (sem ✅ nem ➕)
        const concluido = icTodas.itens[1];
        assert.deepEqual(concluido, {
            id: computePendenciaId("heitor-docs", "Entregar relatório", 0),
            texto: "Entregar relatório",
            feito: true,
            prazo: "2026-12-01",
            hora: null,
            criadaEm: "2026-11-28",
        });

        // Sem data/hora/criadaEm → null
        const estudos = abertas[2];
        assert.deepEqual(estudos?.itens[0], {
            id: computePendenciaId("Estudos", "Ler capítulo 3", 0),
            texto: "Ler capítulo 3",
            feito: false,
            prazo: null,
            hora: null,
            criadaEm: null,
        });
    });
});

describe("CLI brain pendencias e projetos --json", () => {
    let tempRoot: string;
    let vaultDir: string;
    let env: NodeJS.ProcessEnv;

    beforeEach(() => {
        tempRoot = mkdtempSync(join(tmpdir(), "brain-pendencias-cli-"));
        vaultDir = join(tempRoot, "vault");
        env = { ...process.env, BRAIN_HOME: vaultDir };
        assert.equal(runBrain(["init"], { env }).status, 0);
    });

    afterEach(() => {
        rmSync(tempRoot, { recursive: true, force: true });
    });

    it("fluxo completo: adicionar (cria seção + ➕), listar, id estável, concluir (✅) e remover com commits no vault", () => {
        const hojeIso = formatLocalIsoDate(new Date());

        // Lista vazia no início
        const emptyRes = runBrain(["pendencias", "listar", "--json"], { env });
        assert.equal(emptyRes.status, 0, emptyRes.stderr);
        assert.deepEqual(JSON.parse(emptyRes.stdout), { categorias: [] });

        // Adicionar cria seção nova com prazo, hora e ➕
        const add1 = runBrain(
            [
                "pendencias",
                "adicionar",
                "--categoria",
                "heitor-docs",
                "--texto",
                "Escrever artigo para o Arandu",
                "--prazo",
                "2026-12-05",
                "--hora",
                "14:00",
                "--json",
            ],
            { env },
        );
        assert.equal(add1.status, 0, add1.stderr);
        const added1 = (JSON.parse(add1.stdout) as { item: PendenciaJson }).item;
        assert.match(added1.id, /^[0-9a-f]{16}$/);
        assert.equal(added1.texto, "Escrever artigo para o Arandu");
        assert.equal(added1.feito, false);
        assert.equal(added1.prazo, "2026-12-05");
        assert.equal(added1.hora, "14:00");
        assert.equal(added1.criadaEm, hojeIso);

        // Adicionar item sem prazo em outra categoria
        const add2 = runBrain(
            [
                "pendencias",
                "adicionar",
                "--categoria",
                "Pessoal",
                "--texto",
                "Marcar dentista",
                "--json",
            ],
            { env },
        );
        assert.equal(add2.status, 0, add2.stderr);
        const added2 = (JSON.parse(add2.stdout) as { item: PendenciaJson }).item;
        assert.equal(added2.prazo, null);
        assert.equal(added2.hora, null);
        assert.equal(added2.criadaEm, hojeIso);

        // Confere o markdown gravado em pendencias.md
        const md = readFileSync(join(vaultDir, "pendencias.md"), "utf-8");
        assert.ok(
            md.includes(`- [ ] Escrever artigo para o Arandu (📅 05/12/2026 14:00) ➕ ${hojeIso}`),
            md,
        );
        assert.ok(md.includes(`- [ ] Marcar dentista ➕ ${hojeIso}`), md);

        // Listar duas vezes devolve exatamente os mesmos IDs e categorias na ordem do arquivo
        const list1 = JSON.parse(
            runBrain(["pendencias", "listar", "--json"], { env }).stdout,
        ) as ListarPayload;
        const list2 = JSON.parse(
            runBrain(["pendencias", "listar", "--json"], { env }).stdout,
        ) as ListarPayload;
        assert.deepEqual(list1, list2);
        assert.deepEqual(
            list1.categorias.map((c) => c.nome),
            ["heitor-docs", "Pessoal"],
        );
        assert.equal(list1.categorias[0]?.itens[0]?.id, added1.id);
        assert.equal(list1.categorias[1]?.itens[0]?.id, added2.id);

        // Concluir por id marca [x], adiciona ✅ e preserva o mesmo ID
        const concRes = runBrain(["pendencias", "concluir", "--id", added1.id, "--json"], { env });
        assert.equal(concRes.status, 0, concRes.stderr);
        const concluded = (JSON.parse(concRes.stdout) as { item: PendenciaJson }).item;
        assert.equal(concluded.id, added1.id);
        assert.equal(concluded.feito, true);
        assert.equal(concluded.texto, "Escrever artigo para o Arandu");

        const mdAfterConcluir = readFileSync(join(vaultDir, "pendencias.md"), "utf-8");
        assert.ok(
            mdAfterConcluir.includes(
                `- [x] Escrever artigo para o Arandu (📅 05/12/2026 14:00) ➕ ${hojeIso} ✅ ${hojeIso}`,
            ),
            mdAfterConcluir,
        );

        // listar sem --todas omite concluída; --todas inclui
        const listOpen = JSON.parse(
            runBrain(["pendencias", "listar", "--json"], { env }).stdout,
        ) as ListarPayload;
        assert.deepEqual(
            listOpen.categorias.map((c) => c.nome),
            ["Pessoal"],
        );

        const listAll = JSON.parse(
            runBrain(["pendencias", "listar", "--json", "--todas"], { env }).stdout,
        ) as ListarPayload;
        assert.deepEqual(
            listAll.categorias.map((c) => c.nome),
            ["heitor-docs", "Pessoal"],
        );
        assert.equal(listAll.categorias[0]?.itens[0]?.feito, true);

        // Remover por id
        const remRes = runBrain(["pendencias", "remover", "--id", added2.id, "--json"], { env });
        assert.equal(remRes.status, 0, remRes.stderr);
        assert.deepEqual(JSON.parse(remRes.stdout), { removido: added2.id });

        const listAfterRemove = JSON.parse(
            runBrain(["pendencias", "listar", "--json", "--todas"], { env }).stdout,
        ) as ListarPayload;
        assert.equal(listAfterRemove.categorias.length, 1);
        assert.equal(listAfterRemove.categorias[0]?.nome, "heitor-docs");

        // Commits no vault sem co-autor
        const gitLog = execFileSync("git", ["log", "--format=%s%n%b"], {
            cwd: vaultDir,
            encoding: "utf-8",
        });
        assert.match(gitLog, /pendencias: adiciona/);
        assert.match(gitLog, /pendencias: conclui/);
        assert.match(gitLog, /pendencias: remove/);
        assert.doesNotMatch(gitLog, /Co-Authored-By/i);
    });

    it("retorna código 1 para id inexistente e código 2 para argumentos inválidos", () => {
        const concMissing = runBrain(
            ["pendencias", "concluir", "--id", "0000000000000000", "--json"],
            { env },
        );
        assert.equal(concMissing.status, 1);
        assert.match(concMissing.stderr, /não encontrada/i);

        const remMissing = runBrain(
            ["pendencias", "remover", "--id", "0000000000000000", "--json"],
            { env },
        );
        assert.equal(remMissing.status, 1);
        assert.match(remMissing.stderr, /não encontrada/i);

        const badDate = runBrain(
            [
                "pendencias",
                "adicionar",
                "--categoria",
                "Pessoal",
                "--texto",
                "Teste",
                "--prazo",
                "2026-02-30",
                "--json",
            ],
            { env },
        );
        assert.equal(badDate.status, 2);
        assert.match(badDate.stderr, /Prazo inválido/i);

        const horaSemPrazo = runBrain(
            [
                "pendencias",
                "adicionar",
                "--categoria",
                "Pessoal",
                "--texto",
                "Teste",
                "--hora",
                "14:00",
                "--json",
            ],
            { env },
        );
        assert.equal(horaSemPrazo.status, 2);

        const unknownSub = runBrain(["pendencias", "editar"], { env });
        assert.equal(unknownSub.status, 2);
    });

    it("caixa aplicar grava ➕ e brain hoje não deixa ➕ nem ✅ vazarem para a seção Hoje", () => {
        const fakeOrcaBin = createFakeOrcaEmpty(tempRoot);
        const hojeIso = formatLocalIsoDate(new Date());
        const envOrca = { ...env, BRAIN_ORCA_BIN: fakeOrcaBin };

        appendFileSync(
            join(vaultDir, "caixa.md"),
            "- 2026-12-03 08:00 · enviar e-mail hoje às 15:00\n",
            "utf-8",
        );

        const pendentesPayload = JSON.parse(
            runBrain(["caixa", "pendentes", "--json"], { env: envOrca }).stdout,
        ) as { pendentes: Array<{ id: string }> };
        const id = pendentesPayload.pendentes[0]?.id;
        assert.ok(id !== undefined);

        const aplicarRes = runBrain(["caixa", "aplicar"], {
            env: envOrca,
            input: JSON.stringify([
                {
                    id,
                    projeto: null,
                    titulo: "Enviar e-mail importante",
                    data: hojeIso,
                    hora: "15:00",
                },
            ]),
        });
        assert.equal(aplicarRes.status, 0, aplicarRes.stderr);

        const pendMd = readFileSync(join(vaultDir, "pendencias.md"), "utf-8");
        assert.match(pendMd, new RegExp(`Enviar e-mail importante.*➕ ${hojeIso}`));

        const hojeRes = runBrain(["hoje"], { env: envOrca });
        assert.equal(hojeRes.status, 0, hojeRes.stderr);

        const inicio = readFileSync(join(vaultDir, "Início.md"), "utf-8");
        const hojeBlock =
            /<!-- brain:hoje:inicio -->([\s\S]*?)<!-- brain:hoje:fim -->/.exec(inicio)?.[1] ?? "";
        assert.match(hojeBlock, /Enviar e-mail importante — Pessoal \(hoje,/);
        assert.doesNotMatch(hojeBlock, /➕/);
        assert.doesNotMatch(hojeBlock, /✅/);
    });

    it("brain projetos --json segue o contrato com null nos opcionais ausentes", () => {
        // Sem projetos: lista vazia
        const empty = runBrain(["projetos", "--json"], { env });
        assert.equal(empty.status, 0, empty.stderr);
        assert.deepEqual(JSON.parse(empty.stdout), { projetos: [] });

        const repoIc = join(tempRoot, "repos", "heitor-docs");
        const repoApp = join(tempRoot, "repos", "meu-app");
        mkdirSync(repoIc, { recursive: true });
        mkdirSync(repoApp, { recursive: true });

        assert.equal(
            runBrain(
                [
                    "projetos",
                    "add",
                    "heitor-docs",
                    "--nome",
                    "Iniciação científica",
                    "--repo",
                    repoIc,
                    "--ritmo",
                    "semanal",
                    "--reuniao",
                    "terça",
                ],
                { env },
            ).status,
            0,
        );
        assert.equal(
            runBrain(
                ["projetos", "add", "meu-app", "--repo", repoApp, "--ritmo", "5"],
                { env },
            ).status,
            0,
        );

        const res = runBrain(["projetos", "--json"], { env });
        assert.equal(res.status, 0, res.stderr);
        const parsed = JSON.parse(res.stdout) as { projetos: ProjetoJson[] };
        assert.deepEqual(parsed.projetos, [
            {
                slug: "heitor-docs",
                nome: "Iniciação científica",
                status: "ativo",
                repo: repoIc,
                ritmo: "semanal",
                reuniao: "terça",
            },
            {
                slug: "meu-app",
                nome: "meu-app",
                status: "ativo",
                repo: repoApp,
                ritmo: "5d",
                reuniao: null,
            },
        ]);

        // Flag extra inesperada devolve código 2
        const bad = runBrain(["projetos", "--json", "--extra"], { env });
        assert.equal(bad.status, 2);
    });
});
