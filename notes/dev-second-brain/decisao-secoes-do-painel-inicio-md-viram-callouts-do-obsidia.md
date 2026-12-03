---
data: 2026-12-03
projeto: dev-second-brain
status: ativo
---

# Decisão: seções do painel Início.md viram callouts do Obsidian

_Registrado em 2026-12-03._

_Registrado em 2026-12-03._

## O que ficou decidido

O motor grava cada seção mapeada do `Início.md` como **callout** (`> [!todo] Hoje`, `> [!warning] Esfriando`, `> [!info]- Saúde` recolhida). A conversão é a função pura `comoCallout(id, markdown)`, aplicada num ponto só, dentro do `renderSection` (`src/vault/painel.ts`). O mapa seção → tipo fica em `CALLOUT_POR_SECAO`. Seção fora do mapa continua em Markdown puro.

## Por quê

- Callout é sintaxe nativa do Obsidian: aparece como caixa com ícone e cor **também no iPhone**, onde snippets CSS e plugins não chegam (o Remotely Save não sincroniza `.obsidian/` por padrão).
- As seções são delimitadas por comentários HTML (`<!-- brain:id:inicio -->`), que o CSS não consegue usar para agrupar. Sem uma marcação real no Markdown, não dá para estilizar uma seção como um bloco.
- Converter dentro do `renderSection`, e não em cada um dos 6 construtores de seção, mantém uma fonte única e deixa os construtores intactos.

## Alternativas consideradas

- **Só CSS:** descartado. Não acha os limites da seção e não funciona no celular.
- **Mudar cada construtor (`buildProjetosSection` etc.):** descartado. São 6 lugares para manter em sincronia, e eles deixariam de ser testáveis como Markdown simples.
- **Tipos de callout próprios (`[!brain-hoje]`):** descartado por ora. No iPhone, sem CSS, viram caixas genéricas. Os tipos nativos já trazem ícone e cor.
