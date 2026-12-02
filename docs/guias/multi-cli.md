# Guia Multi-CLI — `dev-second-brain`

Este guia mostra como conectar o servidor MCP `dev-second-brain` e usar o CLI `brain` em outras CLIs de agente além do Claude Code (**Codex CLI**, **Antigravity / `agy`** e **GitHub Copilot CLI**).

As instruções globais que fazem essas CLIs rodar `brain estado`, consultar `search_notes` e registrar com `brain log` ficam em [`scripts/install/agents-global.md`](../../scripts/install/agents-global.md), e os arquivos de destino em [`scripts/install/agents-global.paths`](../../scripts/install/agents-global.paths).

---

## Como o servidor MCP é iniciado

No `README.md`, o Claude Code registra o servidor usando o `tsx` instalado no próprio repositório (sem precisar baixar pacote a cada execução):

```bash
"<REPO>/node_modules/.bin/tsx" "<REPO>/src/mcp-server.ts"
```

Alternativamente, com `npx`:

```bash
npx tsx "<REPO>/src/mcp-server.ts"
```

Substitua `<REPO>` pelo caminho absoluto do repositório (por exemplo, `/home/heitor/Projects/dev-second-brain`). Os caminhos internos do servidor são resolvidos a partir de `import.meta.dirname`, então ele funciona chamado de qualquer diretório.

Pré-requisito para busca semântica: Ollama rodando (`sudo systemctl start ollama`) com o modelo `bge-m3` baixado e índice gerado (`npm run ingest`).

---

## 1. Codex CLI (`codex`)

Confirmado em `codex mcp add --help`: o Codex grava servidores MCP em `~/.codex/config.toml`.

### Registrar

```bash
REPO="/home/heitor/Projects/dev-second-brain"
codex mcp add dev-second-brain -- "$REPO/node_modules/.bin/tsx" "$REPO/src/mcp-server.ts"
```

Ou usando `npx`:

```bash
codex mcp add dev-second-brain -- npx tsx /home/heitor/Projects/dev-second-brain/src/mcp-server.ts
```

### Testar

1. Liste os servidores configurados:
   ```bash
   codex mcp list
   ```
   Verifique se `dev-second-brain` aparece com status `enabled`.
2. Abra uma sessão do `codex` dentro de um projeto registrado e peça:
   - *"Rode `brain estado` e consulte `search_notes` no servidor `dev-second-brain` sobre as últimas decisões deste projeto."*

---

## 2. Antigravity CLI (`agy`)

Confirmado na documentação builtin `agy-customizations/docs/mcp_servers.md` e no arquivo já existente `~/.gemini/config/mcp_config.json`.

### Registrar

Edite `~/.gemini/config/mcp_config.json` adicionando a entrada `dev-second-brain` dentro de `mcpServers`:

```json
{
  "mcpServers": {
    "dev-second-brain": {
      "command": "/home/heitor/Projects/dev-second-brain/node_modules/.bin/tsx",
      "args": [
        "/home/heitor/Projects/dev-second-brain/src/mcp-server.ts"
      ]
    }
  }
}
```

Se preferir usar `npx`:

```json
{
  "mcpServers": {
    "dev-second-brain": {
      "command": "npx",
      "args": [
        "tsx",
        "/home/heitor/Projects/dev-second-brain/src/mcp-server.ts"
      ]
    }
  }
}
```

### Testar

1. Inicie uma nova sessão do `agy` dentro de um projeto registrado (regras globais em `~/.gemini/GEMINI.md` e `~/.gemini/config/mcp_config.json` são carregados automaticamente).
2. Peça ao agente para listar as ferramentas MCP disponíveis ou chamar `search_notes` com uma consulta simples (ex.: `"decisões recentes"`).

---

## 3. GitHub Copilot CLI (`copilot`)

Confirmado em `copilot help mcp` e `copilot mcp add --help`: o Copilot CLI grava servidores MCP do usuário em `~/.copilot/mcp-config.json`.

### Registrar

Via CLI:

```bash
REPO="/home/heitor/Projects/dev-second-brain"
copilot mcp add dev-second-brain -- "$REPO/node_modules/.bin/tsx" "$REPO/src/mcp-server.ts"
```

Ou editando `~/.copilot/mcp-config.json` diretamente:

```json
{
  "mcpServers": {
    "dev-second-brain": {
      "type": "local",
      "command": "/home/heitor/Projects/dev-second-brain/node_modules/.bin/tsx",
      "args": [
        "/home/heitor/Projects/dev-second-brain/src/mcp-server.ts"
      ],
      "tools": ["*"]
    }
  }
}
```

### Testar

1. No shell, verifique a configuração gravada:
   ```bash
   copilot mcp list
   copilot mcp get dev-second-brain
   ```
2. Dentro de uma sessão interativa do `copilot`, rode `/mcp list` para confirmar o status `connected` e peça para consultar `search_notes`.

---

## Teste rápido do fluxo completo (qualquer CLI)

Dentro da pasta de um projeto registrado:

1. No terminal, confira que `brain estado` imprime o estado do projeto e que fora de um projeto registrado não imprime nada.
2. Abra a CLI (`codex`, `agy` ou `copilot`) e verifique se ela segue o bloco global: roda `brain estado`, consegue chamar `search_notes` e registra um log com `brain log --titulo "..."` sem tocar em `~/second-brain` diretamente.

---

## O que não foi possível confirmar

- **Gemini CLI (`gemini`):** existe um shim em `~/.local/bin/gemini` gerenciado pelo `mise`, mas o pacote não estava instalado nesta máquina; por isso o comando `gemini mcp add` e o arquivo de configuração específico do Gemini CLI não foram confirmados localmente. O caminho `~/.gemini/GEMINI.md` em `agents-global.paths` atende ao `agy` (confirmado) e, por convenção da ferramenta, também ao Gemini CLI caso venha a ser instalado.
- **Conexão ao vivo do MCP em `codex`, `agy` e `copilot`:** os comandos e caminhos foram confirmados pela ajuda oficial e arquivos locais de configuração, sem alterar as configurações reais desta máquina durante a elaboração deste guia.
- **Carregamento de `~/.codex/AGENTS.md` pelo `codex`:** a pasta `~/.codex` existe nesta máquina, mas o arquivo `AGENTS.md` ainda não existia e `codex --help` não lista explicitamente o caminho do arquivo de instruções globais; o caminho `~/.codex/AGENTS.md` segue a documentação oficial do OpenAI Codex CLI e deve ser validado após o instalador criar o arquivo (perguntando ao Codex quais arquivos de instrução foram carregados).
