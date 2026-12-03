---
data: 2026-12-03
projeto: dev-second-brain
status: ativo
---

# Decisão: calendário próprio do plugin no lugar do plugin Calendar

_Registrado em 2026-12-03._

## O que ficou decidido
A lateral direita usa uma view própria do `brain-painel`: mês com marcadores, agenda do dia (eventos do `brain agenda --json`, com cache em `.brain/agenda-cache.json`) e "Criar nota de hoje". O plugin Calendar da comunidade foi desligado.

## Por quê
- O Calendar só mostra notas diárias; não mostra os eventos do Google Calendar, que eram o ponto.
- Juntar mês + eventos numa view só deixa a lateral como a do amigo, sem dois calendários.

## Alternativas descartadas
- **Manter o Calendar e pôr a agenda numa view ao lado**: dois calendários na mesma barra.
- **Full Calendar (comunidade)**: pesado e com sync próprio de Google, que duplicaria o que o motor já busca pelo Orca.
