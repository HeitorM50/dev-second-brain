---
data: 2026-12-03
projeto: dev-second-brain
status: ativo
---

# Decisão: fila de trabalho = repos dos projetos registrados + aba Para mim

_Registrado em 2026-12-03._

## O que ficou decidido
A fila do `Início.md` tem três abas: Issues e PRs (via `gh issue list`/`gh pr list` nos repos dos projetos registrados no brain) e Para mim (`gh search` com `--assignee @me`). Atualiza no botão, não sozinha.

## Por quê
- Os projetos registrados são o que o Heitor está tocando; a aba Para mim pega o que vem de fora (faculdade, outros repos).
- Atualizar só no clique evita gastar a cota da API do GitHub em segundo plano.

## Alternativas descartadas
- **Só Para mim**: perde issues abertas pelo próprio Heitor nos repos dele.
- **Todos os repos da conta**: ruído de projetos parados.
- **Atualização automática por timer**: gasto de cota sem necessidade.
