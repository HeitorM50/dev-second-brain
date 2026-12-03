---
data: 2026-12-03
projeto: dev-second-brain
status: ativo
---

# Decisão: card do chat mostra a Run como dado lido, sem estado próprio

_Registrado em 2026-12-03._

## O que ficou decidido
O card do Coordenador mostra a Run ativa do projeto lendo o JSON em `~/.local/share/orquestrate/runs/` e o status do terminal no Orca. O plugin não guarda estado próprio da conversa (só lembra o último projeto escolhido no localStorage). "Abrir no Orca" foca o terminal para a conversa completa.

## Por quê
- O mesmo arquivo de estado já alimenta o Painel de Runs do Orca: uma fonte só, sem duas versões que divergem.
- O card é uma janela para a conversa, não uma cópia dela. A conversa de verdade fica no terminal.

## Alternativas descartadas
- **Histórico do chat salvo no vault**: duplicaria o que o Claude Code já guarda e ficaria desatualizado.
- **Transmitir a saída do terminal em tempo real**: complexo; a leitura a cada 15 s, só com o card visível, basta.
