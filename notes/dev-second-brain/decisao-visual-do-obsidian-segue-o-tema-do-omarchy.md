---
data: 2026-12-03
projeto: dev-second-brain
status: ativo
---

# Decisão: visual do Obsidian segue o tema do Omarchy

_Registrado em 2026-12-03._

_Registrado em 2026-12-03._

## O que ficou decidido

O vault usa o tema **Omarchy**, gerado pelo próprio sistema: o `omarchy-theme-set-obsidian` copia o `obsidian.css` do tema atual para todo vault que tenha `.obsidian/`. O visual de cards do painel é o snippet `brain-painel.css`, ligado só no `Início.md` (`cssclasses: painel`). Ele usa **apenas variáveis do tema**, sem nenhuma cor fixa.

## Por quê

- O Heitor pediu o visual do Omarchy. Com o script do sistema, trocar de tema no Omarchy muda o Obsidian junto, sem configuração extra.
- O fundo dos cards é `color-mix(var(--text-normal) 4%, var(--background-primary))`. No tema vantablack, `--background-secondary` também é preto puro, e cards com ele seriam invisíveis. A mistura funciona em qualquer tema, claro ou escuro.
- As cores do grafo saem do `colors.toml` do tema no momento da instalação.

## Alternativas consideradas

- **Tema Minimal + Style Settings:** descartado. São mais dois componentes de terceiros, e as cores ficariam fixas, descoladas do tema do sistema.
- **CSS com a paleta do tema atual copiada:** descartado. Quebra na primeira troca de tema.

## Limitação conhecida

O `graph.json` guarda cores RGB fixas. Elas não acompanham a troca de tema sozinhas.
