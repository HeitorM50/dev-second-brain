// Entrada stdio: o cliente abre um processo destes por sessão. É a forma mais simples, e a que
// volta a valer se o serviço único (mcp-http.ts) for desligado.

import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

import { criarServidor } from "./mcp/ferramentas.js";
import { projectForPath } from "./vault/projects.js";

await criarServidor(() => projectForPath(process.cwd())?.slug).connect(new StdioServerTransport());

// stderr é seguro: não interfere no protocolo.
console.error("[dev-second-brain] servidor MCP conectado");
