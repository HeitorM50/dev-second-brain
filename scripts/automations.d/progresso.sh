# Marca no roadmap da semana o que commits e log provam (src/vault/roadmap-progresso.ts).
criar_automacao \
  "brain-progresso" \
  "50 6 * * *" \
  "$(shell_cmd "$BRAIN" progresso precisa) >/dev/null && $(shell_cmd "$REPO_DIR/scripts/agente-headless.sh") progresso; exit 1" \
  "-"
