# Guia: o vault no Obsidian (notebook)

Abra **`~/second-brain`** com *Open folder as vault*. Não abra o repositório `dev-second-brain`: ele é o motor, e o vault guarda os dados.

## O que já vem configurado

| Peça | Para que serve | Onde mora |
|---|---|---|
| Tema **Omarchy** | Usa as cores e fontes do tema atual do sistema. Ao trocar de tema no Omarchy, o `omarchy-theme-set-obsidian` atualiza o vault sozinho. | `.obsidian/themes/Omarchy/` |
| Snippet **brain-painel** | Transforma as seções do `Início.md` em cards. Usa só variáveis do tema, sem cor fixa. | `.obsidian/snippets/brain-painel.css` |
| Plugin **Homepage** | Abre o Obsidian direto no `Início.md`, em modo leitura. | `.obsidian/plugins/homepage/` |
| Plugin **Calendar** | Calendário na barra da direita. Clicar num dia cria a nota em `diario/AAAA-MM-DD.md`. | `.obsidian/plugins/calendar/` |
| Plugin **Iconize** | Ícones nas pastas dos projetos e nos arquivos principais. | `.obsidian/plugins/obsidian-icon-folder/` |
| Grafo | Uma cor por projeto, tirada do `colors.toml` do tema no dia da instalação. | `.obsidian/graph.json` |

## Como o painel vira cards

1. O motor (`brain painel`, `brain hoje`, etc.) grava cada seção do `Início.md` como **callout**: `> [!todo] Hoje`, `> [!warning] Esfriando`. O mapa seção → tipo fica em `CALLOUT_POR_SECAO`, em `src/vault/painel.ts`.
2. Callout é sintaxe nativa do Obsidian. Ele já aparece como caixa colorida, inclusive no iPhone, onde o snippet CSS não chega.
3. No notebook, o frontmatter `cssclasses: [painel]` do `Início.md` liga o snippet, que dá a cara de card: borda, cantos arredondados e subtítulos em caixa alta.

Texto escrito por você **fora** dos marcadores `<!-- brain:... -->` nunca é alterado.

## Cuidados

- **Feche o Obsidian antes de editar `.obsidian/` à mão.** Ele sobrescreve a configuração ao fechar.
- O `rclone` sincroniza `.obsidian/` com o Dropbox, menos o `workspace*`. O Remotely Save do iPhone **não** baixa essa pasta por padrão, então o celular mantém a própria configuração.
