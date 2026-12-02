# Automação determinística de envio consolidado da fila de e-mails (12h e 19h)
# Carregada por scripts/automations.sh

criar_automacao \
  "brain-resumo" \
  "0 12,19 * * *" \
  "$(shell_cmd "$BRAIN" resumo --enviar); exit 1" \
  "-"
