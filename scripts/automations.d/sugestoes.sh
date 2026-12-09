# Roda sem aba: o precheck chama scripts/agente-headless.sh (ver o comentário lá).
# Automação semanal de sugestões de melhoria por projeto
# Carregada por scripts/automations.sh

criar_automacao \
  "brain-sugestoes" \
  "weekly 1 07:20" \
  "$(shell_cmd "$BRAIN" sugestoes precisa) >/dev/null && $(shell_cmd "$REPO_DIR/scripts/agente-headless.sh") sugestoes; exit 1" \
  "-"
