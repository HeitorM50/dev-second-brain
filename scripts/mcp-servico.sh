#!/usr/bin/env bash
# Um servidor de memória (MCP) para todas as sessões, em vez de um por sessão.
#
#   mcp-servico.sh instalar   cria o token e o serviço, confere que responde e aponta Claude e Codex
#   mcp-servico.sh voltar     volta ao modo de um processo por sessão e desliga o serviço
#   mcp-servico.sh estado     diz se está no ar
#
# Sessões já abertas continuam como estavam; a troca vale para as próximas.
set -euo pipefail

SCRIPTS="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd -- "$SCRIPTS/.." && pwd)"
CFG="$HOME/.config/second-brain"
TOKEN="$CFG/mcp-token"
UNIDADE="$HOME/.config/systemd/user/brain-mcp.service"
CODEX="$HOME/.codex/config.toml"
PORTA=7717
URL="http://127.0.0.1:$PORTA/mcp"
NOME=dev-second-brain

no_ar() {
    # O cabeçalho vai pelo stdin do curl, para o token não aparecer na lista de processos.
    printf 'header = "Authorization: Bearer %s"\n' "$(cat "$TOKEN")" | curl -sf -m 5 -K - "$URL" \
        -H 'content-type: application/json' -H 'accept: application/json, text/event-stream' \
        -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' | grep -q search_notes
}

guardar() { [[ ! -e "$1" ]] || cp -p -- "$1" "$1.bak-$(date +%Y%m%d%H%M%S)"; }

# Troca só a tabela do nosso servidor no config.toml; o resto do arquivo fica byte a byte igual.
codex_tabela() { # conteúdo novo no stdin
    [[ -f "$CODEX" ]] || return 0
    grep -qxF "[mcp_servers.$NOME]" "$CODEX" || { echo "o Codex não usa este servidor; não mexi"; return 0; }
    guardar "$CODEX"
    NOVO="$(cat)" node -e '
        const fs = require("fs"), [arq, nome] = process.argv.slice(1);
        const l = fs.readFileSync(arq, "utf8").split("\n");
        const i = l.indexOf(`[mcp_servers.${nome}]`);
        let j = i + 1;
        // Vai até a próxima tabela que não seja deste servidor.
        while (j < l.length && !(l[j].startsWith("[") && !l[j].startsWith(`[mcp_servers.${nome}.`))) j++;
        while (j > i + 1 && l[j - 1].trim() === "") j--;
        l.splice(i, j - i, ...process.env.NOVO.split("\n"));
        const modo = fs.statSync(arq).mode;
        fs.writeFileSync(arq + ".tmp", l.join("\n"), { mode: modo });
        fs.renameSync(arq + ".tmp", arq);
    ' "$CODEX" "$NOME"
}

claude_stdio() { claude mcp add -s user "$NOME" -- "$REPO/node_modules/.bin/tsx" "$REPO/src/mcp-server.ts" >/dev/null; }

instalar() {
    mkdir -p "$CFG" "$(dirname "$UNIDADE")"
    [[ -s "$TOKEN" ]] || (umask 077; node -p 'require("crypto").randomBytes(32).toString("hex")' > "$TOKEN")
    chmod 600 "$TOKEN"
    cat > "$UNIDADE" <<U
# Gerado por scripts/mcp-servico.sh
[Unit]
Description=Segundo cérebro: servidor de memória para todas as sessões
StartLimitIntervalSec=0

[Service]
Environment="PATH=$(dirname "$(command -v node)"):/usr/local/bin:/usr/bin:/bin"
Environment=BRAIN_MCP_PORT=$PORTA
WorkingDirectory=$REPO
ExecStart="$(command -v node)" --import tsx "$REPO/src/mcp-http.ts"
Restart=always
RestartSec=2
# Se não subir, espaça as tentativas até 1 min; a falha vai para a Saúde.
RestartSteps=5
RestartMaxDelaySec=60
ExecStopPost=-/bin/sh -c '[ "\$SERVICE_RESULT" = success ] || exec "\$0" saude registrar mcp falha "\$SERVICE_RESULT; journalctl --user -u brain-mcp"' "$REPO/bin/brain"
MemoryMax=600M

[Install]
WantedBy=default.target
U
    systemctl --user daemon-reload
    systemctl --user enable brain-mcp.service >/dev/null 2>&1
    systemctl --user restart brain-mcp.service
    for _ in {1..20}; do no_ar && break; sleep 0.5; done
    no_ar || { echo "o serviço não respondeu; não troquei nada. journalctl --user -u brain-mcp" >&2; exit 1; }

    guardar "$HOME/.claude.json"
    claude mcp remove -s user "$NOME" >/dev/null 2>&1 || true
    if ! claude mcp add -s user --transport http "$NOME" "$URL" --header "Authorization: Bearer $(cat "$TOKEN")" >/dev/null; then
        claude_stdio
        echo "o Claude Code não aceitou a troca; voltei ao modo antigo" >&2
        exit 1
    fi
    codex_tabela <<U
[mcp_servers.$NOME]
url = "$URL"
http_headers = { Authorization = "Bearer $(cat "$TOKEN")" }
U
    echo "no ar em $URL; vale para as próximas sessões"
}

voltar() {
    guardar "$HOME/.claude.json"
    claude mcp remove -s user "$NOME" >/dev/null 2>&1 || true
    claude_stdio
    codex_tabela <<U
[mcp_servers.$NOME]
command = "$REPO/node_modules/.bin/tsx"
args = ["$REPO/src/mcp-server.ts"]
U
    systemctl --user disable --now brain-mcp.service >/dev/null 2>&1 || true
    echo "voltou ao modo de um processo por sessão"
}

case "${1:-}" in
    instalar) instalar ;;
    voltar) voltar ;;
    estado) if no_ar; then echo "no ar"; else echo "fora do ar"; exit 1; fi ;;
    *) sed -n '2,/^set /p' "${BASH_SOURCE[0]}" | grep '^#' >&2; exit 2 ;;
esac
