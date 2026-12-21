# Automações do fluxo do celular (carregado por scripts/automations.sh).
# Contrato: criar_automacao <nome> <trigger> <precheck> <prompt|-> [modelo]

# A caixa roda sem aba: o precheck chama scripts/caixa-headless.sh, em que o
# Claude (modo -p, sem ferramentas) só classifica e o motor grava; o `exit 1`
# final diz ao Orca para não abrir agente nenhum. Antes, `caixa sincronizar`
# puxa o brain-inbox (ideias do Duet via GitHub); ele sempre sai 0, então
# sem rede a caixa da Siri segue normal.
criar_automacao \
    "brain-caixa" \
    "*/30 7-23 * * *" \
    "$BRAIN caixa sincronizar >/dev/null 2>&1; $BRAIN reels importar >/dev/null 2>&1; $BRAIN caixa tem-novidade && $(shell_cmd "$REPO_DIR/scripts/caixa-headless.sh"); exit 1" \
    "-"

# De hora em hora (7h–23h), não só às 7h05: com o notebook desligado nesse
# horário o Orca marca "missed" e a seção Hoje ficava dias parada.
criar_automacao \
    "brain-hoje" \
    "5 7-23 * * *" \
    "$BRAIN hoje; exit 1" \
    "-"

