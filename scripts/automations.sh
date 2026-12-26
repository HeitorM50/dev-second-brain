#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd -- "$SCRIPT_DIR/.." && pwd)"
BRAIN="$REPO_DIR/bin/brain"
printf -v BRAIN_Q '%q' "$BRAIN"
ORCA="${ORCA_BIN:-orca}"

# Monta uma linha de comando shell escapando cada token com `printf %q`.
shell_cmd() {
  local out=""
  local token
  for token in "$@"; do
    out+="$(printf '%q ' "$token")"
  done
  printf '%s' "${out% }"
}

DRY_RUN=0

usage() {
  cat <<'EOF'
Uso: scripts/automations.sh [--dry-run]

Registra no Orca todas as automações definidas em scripts/automations.d/*.sh.
É idempotente: pula automações que já existem pelo nome.

Opções:
  --dry-run   Imprime os comandos sem executar o Orca
  -h, --help  Mostra esta ajuda
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --dry-run)
      DRY_RUN=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Argumento desconhecido: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

EXISTING_NAMES=""

carregar_existentes() {
  local raw=""
  if ! raw="$("$ORCA" automations list --json 2>/dev/null)"; then
    # Seguir com a lista vazia faria o script criar tudo de novo: foi assim que a
    # brain-revisao-propor apareceu duas vezes.
    echo "Não consegui listar as automações do Orca ($ORCA). Ele está aberto? Nada foi criado." >&2
    exit 1
  fi
  if [[ -z "$raw" ]]; then
    return 0
  fi

  EXISTING_NAMES="$(printf '%s' "$raw" | node -e '
    const fs = require("node:fs");
    const input = fs.readFileSync(0, "utf8").trim();
    if (!input) process.exit(0);
    try {
      const parsed = JSON.parse(input);
      const candidates =
        Array.isArray(parsed) ? parsed :
        Array.isArray(parsed?.result?.automations) ? parsed.result.automations :
        Array.isArray(parsed?.result?.items) ? parsed.result.items :
        Array.isArray(parsed?.result) ? parsed.result :
        Array.isArray(parsed?.automations) ? parsed.automations :
        Array.isArray(parsed?.items) ? parsed.items :
        [];
      for (const item of candidates) {
        if (item && typeof item.name === "string" && item.name.length > 0) {
          console.log(item.name);
        }
      }
    } catch {
      process.exit(1); // saída que não dá para ler não é o mesmo que "nenhuma automação"
    }
  ')" || {
    echo "Não consegui listar as automações do Orca: resposta ilegível. Nada foi criado." >&2
    exit 1
  }
}

automacao_existe() {
  local nome="$1"
  [[ -n "$EXISTING_NAMES" ]] && printf '%s\n' "$EXISTING_NAMES" | grep -Fxq -- "$nome"
}

imprimir_comando() {
  local out=""
  local arg
  for arg in "$@"; do
    out+="$(printf '%q ' "$arg")"
  done
  printf '%s\n' "${out% }"
}

# Contrato:
#   criar_automacao <nome> <trigger> <precheck> <prompt|-> [modelo] [timeout_s]
# - timeout_s: limite do precheck em segundos (padrão 300).
# - prompt == "-" indica job determinístico (executado no precheck com exit 1).
# - modelo padrão para jobs com agente: haiku.
criar_automacao() {
  local nome="$1"
  local trigger="$2"
  local precheck="$3"
  local prompt="$4"
  local modelo="${5:-haiku}"
  local timeout="${6:-300}"

  if [[ "$DRY_RUN" -eq 0 ]] && automacao_existe "$nome"; then
    echo "Pulando automação já existente: $nome"
    return 0
  fi

  local -a cmd=("$ORCA" automations create --name "$nome")

  if [[ "$trigger" =~ ^(daily|weekdays)[[:space:]]+([0-9]{2}:[0-9]{2})$ ]]; then
    cmd+=(--trigger "${BASH_REMATCH[1]}" --time "${BASH_REMATCH[2]}")
  elif [[ "$trigger" =~ ^weekly[[:space:]]+([0-6])[[:space:]]+([0-9]{2}:[0-9]{2})$ ]]; then
    cmd+=(--trigger weekly --day "${BASH_REMATCH[1]}" --time "${BASH_REMATCH[2]}")
  else
    cmd+=(--trigger "$trigger")
  fi

  if [[ -n "$precheck" && "$precheck" != "-" ]]; then
    if [[ "$BRAIN" != "$BRAIN_Q" ]]; then
      precheck="${precheck//"$BRAIN"/$BRAIN_Q}"
    fi
    # 300 s: as tarefas de IA rodam o agente dentro do precheck (modo sem aba)
    # e levam alguns minutos; o padrão do Orca (60 s) as cortaria no meio.
    cmd+=(--precheck "$precheck" --precheck-timeout "$timeout")
  fi

  if [[ "$prompt" == "-" ]]; then
    cmd+=(
      --prompt "Job determinístico executado no precheck (não deve rodar agente)."
      --provider claude
      --workspace "path:$REPO_DIR"
    )
  else
    cmd+=(
      --prompt "$prompt"
      --provider claude
      --workspace "path:$REPO_DIR"
      "--extra-agent-args=--model $modelo"
    )
  fi

  if [[ "$DRY_RUN" -eq 1 ]]; then
    imprimir_comando "${cmd[@]}"
    return 0
  fi

  "${cmd[@]}"
}

if [[ "$DRY_RUN" -eq 0 ]]; then
  carregar_existentes
fi

shopt -s nullglob
for arquivo in "$SCRIPT_DIR/automations.d/"*.sh; do
  # shellcheck source=/dev/null
  source "$arquivo"
done
