---
data: 2026-12-03
projeto: dev-second-brain
status: ativo
---

# Decisão: Ship sobe um worker Claude no Orca em worktree novo, sem commit

_Registrado em 2026-12-03._

## O que ficou decidido
O botão Ship de uma issue, depois de confirmação, roda `orca worktree create --agent claude --issue <n>` com a issue como prompt, num worktree novo (`issue-<n>`). O worker não faz commit nem push; a revisão do diff fica com o Heitor.

## Por quê
- Isolamento: cada issue no seu worktree, sem mexer no checkout principal.
- A confirmação e a ausência de commit mantêm o humano no controle do que entra no repo.
- O conteúdo da issue vai escapado dentro de delimitadores, para um título malicioso não fechar o prompt.

## Alternativas descartadas
- **Copilot cloud agent (assign na issue)**: abre PR sozinho no GitHub; o Heitor preferiu rodar local e revisar antes.
- **Só abrir a issue no navegador**: não tira trabalho do Heitor.
