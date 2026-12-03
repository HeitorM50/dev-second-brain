---
data: 2026-12-03
projeto: dev-second-brain
status: ativo
---

# Decisão: plugin chama CLIs externos via execFile, sem shell

_Registrado em 2026-12-03._

## O que ficou decidido
O plugin roda `brain`, `gh` e `orca-ide` com `execFile` (argumentos em array, sem shell), com caminho absoluto configurável nas settings. O helper `rodar()` nunca rejeita por código de saída diferente de zero; só rejeita se o programa não abre.

## Por quê
- Texto vindo de issue do GitHub ou digitado no chat vai como argumento. Com shell, `$(...)` ou `;` virariam comando (injeção). Com `execFile` viram texto.
- O Obsidian aberto pelo menu não herda o PATH do terminal, e `orca` só existe dentro dos terminais do Orca; por isso o caminho absoluto (`~/.local/bin/orca-ide`).

## Alternativas descartadas
- **`exec` com string de comando**: mais curto, mas abre injeção.
- **Depender do PATH**: quebra quando o Obsidian é aberto fora do terminal.
