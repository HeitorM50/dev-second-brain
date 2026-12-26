import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

import { criarHttp } from "../src/mcp-http.js";
import { initVault } from "../src/vault/init.js";
import { addProject } from "../src/vault/projects.js";

const TOKEN = "t".repeat(40);
const { http, ocupado } = criarHttp(TOKEN);
let raiz: string;
let porta: number;

function pedir(headers: Record<string, string>, corpo = "{}", method = "POST", path = "/mcp"): Promise<number> {
    return new Promise((ok, erro) => {
        const r = request({ host: "127.0.0.1", port: porta, path, method, headers: { "content-type": "application/json", ...headers } },
            (res) => { res.resume(); ok(res.statusCode ?? 0); });
        r.on("error", erro);
        r.end(corpo);
    });
}
async function cliente(): Promise<Client> {
    const c = new Client({ name: "teste", version: "1" });
    await c.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${porta}/mcp`),
        { requestInit: { headers: { authorization: `Bearer ${TOKEN}` } } }) as Parameters<Client["connect"]>[0]);
    return c;
}

before(async () => {
    raiz = mkdtempSync(join(tmpdir(), "brain-mcp-"));
    process.env["BRAIN_HOME"] = join(raiz, "vault");
    process.env["OLLAMA_HOST"] = "http://127.0.0.1:9"; // sem Ollama: a nota é salva mesmo assim
    initVault();
    for (const slug of ["um", "dois"]) addProject({ slug, nome: slug, repo: raiz });
    await new Promise<void>((ok) => http.listen(0, "127.0.0.1", ok));
    porta = (http.address() as AddressInfo).port;
});
after(() => {
    http.close(); http.closeAllConnections();
    delete process.env["BRAIN_HOME"]; delete process.env["OLLAMA_HOST"];
    rmSync(raiz, { recursive: true, force: true });
});

describe("servidor de memória por HTTP", () => {
    const auth = { authorization: `Bearer ${TOKEN}` };

    it("recusa sem token, com token errado, página da web e domínio disfarçado", async () => {
        assert.equal(await pedir({}), 401);
        assert.equal(await pedir({ authorization: "Bearer errado" }), 401);
        assert.equal(await pedir({ ...auth, origin: "https://site.com" }), 403);
        assert.equal(await pedir({ ...auth, origin: "null" }), 403);
        assert.equal(await pedir({ ...auth, host: "site.com" }), 403);
        assert.equal(await pedir(auth, "", "GET"), 405);
        assert.equal(await pedir(auth, "{}", "POST", "/outra"), 404);
        assert.equal(await pedir(auth, "não é json"), 400);
        assert.equal(await pedir(auth, `"${"x".repeat(5 * 1024 * 1024)}"`).catch(() => 400), 400);
    });

    it("oferece as mesmas cinco ferramentas", async () => {
        const c = await cliente();
        assert.deepEqual((await c.listTools()).tools.map((t) => t.name).sort(),
            ["add_vault", "list_vaults", "review_decisions", "save_note", "search_notes"]);
        await c.close();
    });

    it("sessões gravando ao mesmo tempo não se misturam nem se perdem", async () => {
        const clientes = await Promise.all(Array.from({ length: 6 }, cliente));
        await Promise.all(clientes.map((c, i) => c.callTool({
            name: "save_note",
            arguments: { vault: i % 2 === 0 ? "um" : "dois", title: `Decisão ${i}`, content: `corpo-${i}` },
        })));
        await Promise.all(clientes.map((c) => c.close()));
        for (const [slug, indices] of [["um", [0, 2, 4]], ["dois", [1, 3, 5]]] as const) {
            const dir = join(raiz, "vault", "projetos", slug, "decisoes");
            const notas = readdirSync(dir).filter((n) => n.endsWith(".md"));
            assert.equal(notas.length, 3, slug);
            const texto = notas.map((n) => readFileSync(join(dir, n), "utf-8")).join("");
            for (const i of indices) assert.match(texto, new RegExp(`Decisão ${i}[\\s\\S]*corpo-${i}`));
        }
        await new Promise((ok) => setTimeout(ok, 50));
        assert.equal(ocupado(), false);
    });
});
