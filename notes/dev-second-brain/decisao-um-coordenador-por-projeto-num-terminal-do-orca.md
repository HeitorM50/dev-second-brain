---
data: 2026-12-03
projeto: dev-second-brain
status: ativo
---

# Decisão: um Coordenador por projeto num terminal do Orca

_Registrado em 2026-12-03._

## O que ficou decidido
O card de chat do `Início.md` tem um seletor de projeto. Cada projeto tem um terminal do Orca chamado `Coordenador · <slug>`, rodando `claude` no repo do projeto, que usa a skill `/orquestrar`. "Enviar" = `orca terminal send`; "Ver resposta" = `orca terminal read --screen`.

## Por quê
- O Heitor quer um bot orquestrador como o Aegis do amigo: dá o objetivo e o coordenador divide entre workers.
- O terminal do Orca já tem sessão, histórico e permissões; o plugin só conversa com ele, sem reimplementar um agente.
- Um por projeto mantém o contexto de cada repo separado.

## Alternativas descartadas
- **Chat direto pela API dentro do plugin**: custo de API (o projeto é custo zero) e sem as skills nem o Orca.
- **`claude -p` a cada mensagem**: perde o contexto entre mensagens e não orquestra workers.
- **Um coordenador global para todos os projetos**: mistura contextos e roda na pasta errada.
