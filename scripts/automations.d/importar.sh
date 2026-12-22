#!/usr/bin/env bash
# Automação da triagem das conversas importadas (brain importar).
#
# NÃO é executável sozinho: é carregado (source) por scripts/automations.sh.
#
# Às 20:15, se houver conversa pendente, o haiku tria até 10 (≈20 s cada, dentro
# dos 300 s do precheck). As propostas geradas são decididas pelo agente revisor
# às 20:45 (automations.d/revisao.sh). Export grande anda 10 por dia, sem ninguém.
criar_automacao "brain-importar" "15 20 * * *" \
    "$BRAIN importar pendentes >/dev/null && $(shell_cmd "$REPO_DIR/scripts/importar-headless.sh") --max 10; exit 1" -
