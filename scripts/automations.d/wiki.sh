# Roda sem aba: o precheck chama scripts/agente-headless.sh (ver o comentário lá).
# Automação diária do wiki de síntese por projeto (ver src/vault/wiki.ts).
# Carregada por scripts/automations.sh
#
# Barata quando nada mudou: `brain wiki precisa` compara o hash das notas com o da
# última compilação e sai com exit 1, então o Claude nem é chamado. Quando há
# trabalho, compila no máximo 3 projetos por dia (timeout de 300 s do precheck).

criar_automacao \
  "brain-wiki" \
  "0 7 * * *" \
  "$(shell_cmd "$BRAIN" wiki precisa) >/dev/null && $(shell_cmd "$REPO_DIR/scripts/agente-headless.sh") wiki; exit 1" \
  "-"
