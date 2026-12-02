# Automação determinística do painel diário (Início.md)
# Carregada por scripts/automations.sh

criar_automacao \
  "brain-painel" \
  "daily 07:00" \
  "$(shell_cmd "$BRAIN" painel); exit 1" \
  "-"
