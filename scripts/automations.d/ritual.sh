# O roadmap roda sem aba: o precheck chama scripts/agente-headless.sh (ver o comentário lá).
# Automações do ritual semanal (verificação determinística + rascunho de roadmap)
# Carregada por scripts/automations.sh

criar_automacao \
  "brain-ritual-verificar" \
  "50 11,18 * * *" \
  "$(shell_cmd "$BRAIN" ritual verificar); exit 1" \
  "-"

criar_automacao \
  "brain-roadmap" \
  "daily 07:10" \
  "$(shell_cmd "$BRAIN" ritual precisa-roadmap) >/dev/null && $(shell_cmd "$REPO_DIR/scripts/agente-headless.sh") roadmap; exit 1" \
  "-"
