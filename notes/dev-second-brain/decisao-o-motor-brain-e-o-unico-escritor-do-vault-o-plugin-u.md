---
data: 2026-12-03
projeto: dev-second-brain
status: ativo
---

# Decisão: o motor brain é o único escritor do vault; o plugin usa o CLI em JSON

_Registrado em 2026-12-03._

## O que ficou decidido
O plugin do Obsidian nunca edita `pendencias.md`, `Início.md` etc. direto. Lê e grava pelo CLI: `brain projetos --json`, `brain pendencias listar|adicionar|concluir|remover`, `brain agenda --json`.

## Por quê
- O motor já cuida da trava (`caixa`), do commit no git do vault e do formato (➕/✅ com data). Um segundo escritor duplicaria tudo isso e criaria corrida com o sync do rclone e com os jobs agendados.
- Um só dono do formato: se o markdown mudar, muda num lugar.

## Alternativas descartadas
- **Plugin editando o `.md` via API do Obsidian (`vault.modify`)**: mais rápido, mas sem trava nem commit, e com risco de pisar em escrita do motor.
- **Servidor HTTP local do motor**: um processo a mais sempre de pé, sem ganho para uso de uma pessoa só.

## Custo aceito
Cada ação abre um processo Node (centenas de ms). Aceitável para cliques humanos.
