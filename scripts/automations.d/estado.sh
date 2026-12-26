#!/usr/bin/env bash
# Atualiza o estado.md dos projetos que só receberam log de workers ou de outras CLIs
# (ver src/vault/estado-log.ts). Carregada por scripts/automations.sh.
#
# Às 06:40, antes do brain-painel das 07:00, que mostra o "próximo passo" de cada estado.
# Sem projeto atrasado, `precisa` sai com 1 e o Claude nem é chamado. Teto: 4 por dia.

criar_automacao \
  "brain-estado" \
  "40 6 * * *" \
  "$(shell_cmd "$BRAIN" estado precisa) >/dev/null && $(shell_cmd "$REPO_DIR/scripts/agente-headless.sh") estado; exit 1" \
  "-"
