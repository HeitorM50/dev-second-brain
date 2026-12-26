// Entrada HTTP: um processo só para todas as sessões, em vez de dois por sessão (~60 MB cada par).
//
// Sem estado de propósito: cada pedido é completo em si. Assim o serviço pode reiniciar com sessões
// abertas sem que nenhuma perca a conexão.
//
// Segurança: escuta só em 127.0.0.1, mas isso não basta, porque qualquer página aberta no navegador
// também alcança 127.0.0.1. Por isso o token, a recusa de pedidos com Origin (que só navegador
// manda) e a checagem do Host (um site pode apontar o próprio domínio para 127.0.0.1).

import { execFileSync } from "node:child_process";
import { createHash, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";

import { readHealth, recordHealth } from "./health.js";
import { criarServidor } from "./mcp/ferramentas.js";

const PORTA_PADRAO = 7717;
const MAX_CORPO = 4 * 1024 * 1024;
const CONFERIR_VERSAO_MS = 60_000;

const hash = (texto: string): Buffer => createHash("sha256").update(texto).digest();

function recusar(res: ServerResponse, status: number, mensagem: string): void {
    res.writeHead(status, { "content-type": "application/json", connection: "close" });
    res.end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32000, message: mensagem }, id: null }));
}

async function lerCorpo(req: IncomingMessage): Promise<unknown> {
    const partes: Buffer[] = [];
    let total = 0;
    for await (const parte of req) {
        total += (parte as Buffer).length;
        if (total > MAX_CORPO) {
            throw new Error("corpo grande demais");
        }
        partes.push(parte as Buffer);
    }
    return JSON.parse(Buffer.concat(partes).toString("utf-8"));
}

export function criarHttp(token: string): { http: Server; ocupado: () => boolean } {
    const esperado = hash(`Bearer ${token}`);
    let emAndamento = 0;

    const http = createServer((req, res) => {
        const host = (req.headers.host ?? "").replace(/:\d+$/, "");
        if (req.headers.origin !== undefined || (host !== "127.0.0.1" && host !== "localhost")) {
            recusar(res, 403, "Origem não permitida.");
            return;
        }
        if (!timingSafeEqual(hash(req.headers.authorization ?? ""), esperado)) {
            recusar(res, 401, "Token ausente ou inválido.");
            return;
        }
        if (req.url !== "/mcp" || req.method !== "POST") {
            recusar(res, req.url === "/mcp" ? 405 : 404, "Use POST /mcp.");
            return;
        }

        emAndamento += 1;
        res.on("close", () => { emAndamento -= 1; });
        void (async () => {
            let corpo: unknown;
            try {
                corpo = await lerCorpo(req);
            } catch (error) {
                recusar(res, 400, error instanceof Error ? error.message : String(error));
                return;
            }
            const servidor = criarServidor();
            // Sem gerador de sessão = sem estado; JSON simples em vez de stream.
            const transporte = new StreamableHTTPServerTransport({ enableJsonResponse: true });
            res.on("close", () => { void servidor.close(); });
            await servidor.connect(transporte as Parameters<typeof servidor.connect>[0]);
            await transporte.handleRequest(req, res, corpo);
        })().catch((error: unknown) => {
            console.error("[dev-second-brain] erro no pedido:", error);
            if (!res.headersSent) recusar(res, 500, "Erro interno.");
        });
    });
    return { http, ocupado: () => emAndamento > 0 };
}

function commitAtual(repo: string): string | null {
    try {
        return execFileSync("git", ["-C", repo, "rev-parse", "HEAD"], { encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    } catch {
        return null;
    }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
    const arquivoToken = process.env["BRAIN_MCP_TOKEN_FILE"] ?? join(homedir(), ".config", "second-brain", "mcp-token");
    const token = readFileSync(arquivoToken, "utf-8").trim();
    if (token.length < 32) {
        throw new Error(`Token curto demais em ${arquivoToken}.`);
    }
    const porta = Number(process.env["BRAIN_MCP_PORT"] ?? PORTA_PADRAO);
    const { http, ocupado } = criarHttp(token);
    http.listen(porta, "127.0.0.1", () => {
        console.error(`[dev-second-brain] MCP em http://127.0.0.1:${porta}/mcp`);
        if (readHealth()["mcp"]?.ok === false) recordHealth("mcp", true);
    });

    // Código novo só vale depois de reiniciar. Um commit novo encerra o processo quando ninguém o
    // usa, e o systemd o sobe de novo. Olha o commit, e não os arquivos,
    // para não reiniciar a cada tecla de quem edita (mas o que sobe é a pasta como estiver).
    const repo = resolve(import.meta.dirname, "..");
    const inicial = commitAtual(repo);
    setInterval(() => {
        const agora = commitAtual(repo);
        if (agora !== null && agora !== inicial && !ocupado()) {
            console.error("[dev-second-brain] código novo; reiniciando");
            process.exit(0);
        }
    }, CONFERIR_VERSAO_MS).unref();
}
