# Card "Foco" no painel do Obsidian — design curto

## Intenção
Ao abrir o Obsidian, o Heitor quer ver **o que fazer**, sem montar nada ali:
o que tem hoje (com o checklist de cada bloco), o que a semana pede e o que está
em aberto nos projetos. Hoje isso está espalhado entre a agenda, os roadmaps e a
cabeça dele, e a seção "Hoje" do Início.md fica parada quando o notebook está
desligado às 7h05.

## Objetivos
- **Hoje:** cada evento do dia com o checklist e os links que estão na descrição.
  Aula sem descrição aparece só com o título.
- **Esta semana:** a Meta da semana (evento de dia inteiro que começa com "📌 Meta")
  e uma linha por dia com os blocos de estudo (títulos) dos próximos 7 dias.
- **Em aberto:** por projeto com roadmap, as tarefas que faltam no roadmap mais
  recente (`- [ ]`), "N de M feitas" e a data da próxima reunião; mais as
  pendências com prazo nos próximos 7 dias.
- Sempre atual **ao abrir** o painel, sem depender de horário agendado.

## Não-objetivos
- O painel **não planeja**. Quem distribui o estudo pelos blocos é o Claude, na
  agenda. O card só lê.
- Marcar o checklist do evento pelo card (ele continua sendo editado na agenda).
- Mostrar a ligação entre estudo, projetos e perfil.
- Arrumar os `estado.md` velhos de "Projetos ativos".

## Anti-objetivo
Virar mais uma lista longa. Se o card precisar de rolagem para ver "hoje", falhou.
Por isso "hoje" vem primeiro e as outras seções vêm recolhidas por padrão.

## Abordagens
- **A. Estender a seção markdown `brain hoje`:** o motor escreve o card no
  Início.md, numa automação mais frequente. É simples, mas continua dependendo do
  agendamento (o problema de hoje) e mistura texto gerado com a nota.
- **B. Bloco do plugin `brain-foco` que chama `brain foco --json` ao abrir
  (escolhida, decisão do Claude a partir de "trabalha aí"):** é o mesmo padrão da
  fila e do To-do. Mostra o cache na hora e atualiza em segundo plano, então está
  sempre fresco quando o Heitor olha. O motor continua sendo quem lê tudo; o
  plugin só desenha.
- Descartada: o plugin chamar a agenda e ler os roadmaps por conta própria.
  Duplicaria a lógica do motor e quebraria a regra "motor lê e grava, plugin desenha".

## Como (decisões do Claude)
- **Motor:** novo comando `brain foco [--json] [--atualizar]`.
  - A lista de eventos (hoje até +7 dias) vem de `orca calendar list`. A descrição
    é buscada com `orca calendar get` **só** para os eventos de hoje e para a Meta
    da semana (~1 s cada).
  - Checklist = linhas da descrição com ☐/☑/✅ ou `- [ ]`/`- [x]`; links = URLs da
    descrição. O resto da descrição não aparece.
  - Roadmap = o arquivo mais recente em `projetos/<slug>/roadmaps/`. A próxima
    reunião vem do campo `reuniao` do projeto.md.
  - Cache em `.brain/foco.json` com validade de 15 min; `--atualizar` força a
    busca. Sem rede/Orca, devolve o cache com `erro` preenchido.
- **Plugin:** bloco ```` ```brain-foco``` ```` no topo do Início.md, com botão ↻.
  Ao montar, mostra o cache e roda `brain foco --json` em segundo plano. "Esta
  semana" e "Em aberto" ficam recolhidas.
- **Seção "Hoje" antiga:** *continua* no Início.md (mudança em relação à versão
  aprovada). O plugin é `isDesktopOnly`, então no iPhone o card não aparece, e a
  seção em callout é o que o Heitor vê no celular. No desktop o card fica acima
  dela. A automação `brain-hoje` passa a rodar de hora em hora (7h–23h), para a
  seção não ficar parada quando o notebook perde as 7h05.

## Fica com o implementador
Layout e CSS do card (seguindo os cards de área), texto dos estados vazios e o
formato exato do JSON, desde que coberto por testes.
