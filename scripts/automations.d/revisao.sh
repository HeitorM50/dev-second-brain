#!/usr/bin/env bash
# Automações da revisão do log (tarefa "revisao").
#
# NÃO é executável sozinho: é carregado (source) por scripts/automations.sh, que já define
# BRAIN, ORCA e a função  criar_automacao <nome> <trigger> <precheck> <prompt|-> [modelo].
#
# O agente nunca edita arquivos do vault: tudo passa pelo CLI `brain revisar`.

# 1) Propõe, uma vez por dia às 20:00. O precheck só decide se há trabalho
#    (exit 0 = há projeto com log novo desde o cursor); sem log novo, o agente nem roda.
# Roda sem aba: o precheck chama scripts/agente-headless.sh revisao, que lê o
# contexto de cada projeto, pede as propostas ao Claude (modo -p, sem
# ferramentas) e as entrega a `brain revisar propor`. O `exit 1` final diz ao
# Orca para não abrir agente nenhum.
criar_automacao "brain-revisao-propor" "0 20 * * *" \
    "$BRAIN revisar tem-novidade >/dev/null && $(shell_cmd "$REPO_DIR/scripts/agente-headless.sh") revisao; exit 1" -

# 2) Aplica, a cada 15 minutos. Determinístico (sem IA, custo de cota zero): o próprio precheck
#    grava as notas aprovadas e termina com exit 1, então o agente nunca chega a rodar.
criar_automacao "brain-revisao-aplicar" "*/15 * * * *" "$BRAIN revisar aplicar; exit 1" -
