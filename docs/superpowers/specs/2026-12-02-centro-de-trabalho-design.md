# Centro de trabalho — design

_Data: 2026-12-02 · Status: aprovado pelo Heitor em 2026-12-02_

Evolução do dev-second-brain: de "serviço de busca de decisões" para um **centro de
trabalho no Obsidian que toma a iniciativa**, servindo ao Heitor e aos agentes dele.

---

## 1. Intenção e porquê

O Heitor toca muitos projetos em paralelo ou em sequência rápida (hackathons, um case
de vaga, busca de emprego, iniciação científica, projetos pessoais), cada um num
repositório diferente (24 em `~/Projects`). O que trava não é planejamento nem esforço:
**tudo depende de ele lembrar de começar**.

Evidências levantadas em 2026-12-02:

| Dor | Evidência |
|---|---|
| Projetos sem prazo externo esfriam sem ele perceber | `heitor-docs` (IC) 22 dias sem commit; `dev-second-brain` 110 dias |
| Hábito que funcionava morreu por falta de gatilho | Roadmaps semanais da IC: toda semana em julho, depois a cada 2–3 semanas, último em 09/nov. Quem montava era o Claude, mas só quando o Heitor pedia |
| Trabalho virou rajada no dia do prazo | Commits da IC por mês: 18 → 6 → 10 → 4 → 3, e os últimos caem nas terças (dia da reunião com o orientador) |
| Retomar um projeto custa caro | Toda sessão começa com "como a gente tinha parado? me explica tudo" |
| Captura dependente de lembrar | Regra de registro no `CLAUDE.md` do grupo03: 0 notas gravadas |
| Falha silenciosa | O modelo `bge-m3` sumiu do Ollama e ninguém percebeu; a busca está quebrada |

Projetos **com** data o Heitor não perde: ele vê na agenda (Google Calendar, exibido na
barra do Omarchy) e cumpre. Ele também lê e-mail o dia todo, e já recebe resultados de um
agente às 12h e às 19h.

**Conclusão de design:** os agentes já funcionam bem quando chamados; falta quem os
chame. O sistema precisa tomar a iniciativa pelos canais que o Heitor já olha (agenda,
e-mail, Obsidian) em vez de inventar canais novos.

---

## 2. Objetivo

> Abrir um lugar só e já saber o que fazer, enquanto os agentes trabalham com o mesmo
> contexto que eu vejo, sem eu ter que montar nada na mão.

### Critérios de sucesso (palavras do Heitor, organizadas)

1. **Conhecimento concentrado por projeto, servindo aos agentes**: contexto em
   documentação, de forma eficiente e com menos tokens.
2. **Abrir e ver o que fazer**: o que tem hoje, quais projetos estão parados, o que dá
   para melhorar em cada um.
3. **Menos trabalho repetitivo**: agenda e "o que fazer" se montam sozinhos.
4. **Pendências capturadas sem esforço**: "cuspir" do celular e ficar registrado.
   (O que mais surge são pendências; ideias criativas novas são raras.)
5. **Sugestões**: o sistema propõe melhorias e ideias.

Os critérios 1 e 2 se resolvem com a mesma peça: o `estado.md` de cada projeto é o que o
Heitor lê no painel **e** o que o agente recebe ao começar a sessão (~30 linhas em vez de
reler o repositório).

### Régua de um mês _(proposta do Claude; o Heitor pode ajustar)_

- A IC tem trabalho em pelo menos 2 dias por semana além da terça, por 4 semanas seguidas.
- Sessões em projetos registrados começam com o estado já carregado; "onde a gente
  parou?" deixa de ser a primeira pergunta.
- Pendências passam a entrar pelo atalho do celular, e não pelo bloco de notas.
- Nenhuma automação fica quebrada por mais de um dia sem o Heitor saber.

---

## 3. Não-objetivos e anti-objetivos

**Não-objetivos**
- Substituir o Google Calendar ou o `unb-prazos`: são canais de saída, não concorrentes.
- Montar um sistema de vida completo no dia 1 (como o painel do Aegis). O painel cresce
  conforme a necessidade.
- Interface própria (app ou site). O Obsidian é a interface.
- Gerar notas a partir de commits do git (decisão anterior, mantida: commit não é decisão).

**Anti-objetivos**: seria fracasso mesmo funcionando tecnicamente se:
- o Heitor precisar **lembrar de abrir, rodar ou alimentar** algo para o sistema
  funcionar. Esse é o padrão que matou o roadmap da IC e o dev-second-brain;
- chegar **e-mail demais**. Só escrever quando houver ação; no máximo 2 por dia;
- algo **quebrar calado** (como o Ollama).

---

## 4. Restrições

- **Custo zero.** Sem serviços pagos e sem API paga. Agentes automáticos rodam com
  `claude -p` (o Claude Code sem conversa: recebe uma tarefa, executa e sai), usando o plano
  que o Heitor já tem.
- **iPhone + notebook Linux (Omarchy/Arch).**
- **O notebook é o motor.** Ele pode estar desligado nos horários agendados; tarefas
  atrasadas rodam ao ligar.
- **Markdown local como fonte da verdade**; índices são derivados (princípio do projeto,
  mantido).
- **Vários agentes:** Claude Code, workers do Orca (Claude, agy, Copilot), Codex.
- **Modo de trabalho do repo:** o Claude implementa em checkpoints pequenos e explica; o
  Heitor entende e decide arquitetura e stack. Nada de commit ou push sem ele pedir.

---

## 5. Abordagens consideradas

| Forma | Como funciona | Troca |
|---|---|---|
| **1. Notebook como motor, e-mail como ponte** | Captura por e-mail para si mesmo; resumos por e-mail; Obsidian só no notebook | Zero app novo, mas sem painel no celular e captura mais lenta |
| **2. Notebook como motor + Obsidian sincronizado no celular** ✅ | Vault sincronizado com o iPhone; o motor roda no notebook, perto do Orca, do Ollama e dos repositórios | Experiência completa; a sincronização é uma peça a mais |
| **3. Nuvem como motor** | Vault num repo GitHub privado; rotinas agendadas na nuvem | Roda com o notebook desligado, mas não enxerga o Orca, o Ollama nem os repos sem push, e os dados pessoais vão para o GitHub |

**Escolhida pelo Heitor: Forma 2.**

### Sincronização com iPhone, sem custo

| Opção | Veredito |
|---|---|
| **Dropbox grátis (2 GB) + plugin Remotely Save no iPhone + rclone no notebook** ✅ | Grátis; o Remotely Save suporta Dropbox na versão gratuita |
| Google Drive + Remotely Save | Descartado: o Remotely Save só sincroniza Google Drive na versão PRO, uma assinatura do plugin. O plano Google One (mais espaço) **não** libera isso. O Obsidian iOS também não abre pastas do Google Drive pelo app Arquivos |
| iCloud via rclone | Descartado: Linux não tem cliente oficial, e o token expira a cada 30 dias (quebraria calado) |
| Git no celular (Obsidian Git / Working Copy) | Descartado: o mobile é "muito instável" segundo o próprio plugin; o push no Working Copy é pago |
| Syncthing | Descartado: não há app oficial para iOS; o Möbius Sync é pago |
| Obsidian Sync | Descartado: pago |

**Captura** é separada da sincronização: um **Atalho do iPhone** ("Anotar pendência",
disparado pela Siri, por um widget ou pelo botão de Ação) acrescenta uma linha com data e
hora em `caixa.md` direto no Dropbox. Não precisa abrir o Obsidian.

---

## 6. Decisões já tomadas

| Decisão | Quem | Por quê |
|---|---|---|
| Forma 2 (notebook motor + Obsidian no celular) | Heitor | Motor perto do Orca, do Ollama e dos repos; celular é onde as pendências nascem |
| Custo zero; Dropbox + Remotely Save + rclone + Atalhos | Heitor (custo zero), Claude (stack) | iPhone sem opção gratuita confiável via iCloud ou Git |
| Vault central `~/second-brain/` | Heitor | Notas espalhadas dentro dos repos não eram lidas |
| Captura automática, revisão depois | Heitor | Aprovar na hora dependia de ele estar presente, e não aconteceu |
| `estado.md` atualizado **sem** aprovação; decisões e aprendizados **com** aprovação | Claude (proposta aceita no fluxo) | O estado é reescrito sempre e o git desfaz erros; o acervo permanente precisa de curadoria |
| Canais de saída: Google Calendar (datas) e e-mail (ações) | Heitor | São os canais que ele já olha |
| MCP para agentes em conversa; CLI para automações | Claude (recomendação explicada) | Custo de token vem do que entra no contexto, não do transporte; hooks e timers são scripts e chamam CLI naturalmente |

---

## 7. Desenho

### 7.1 Estrutura do vault

```
~/second-brain/                     ← vault do Obsidian, sincronizado via Dropbox
├── Início.md                       ← painel (seções geradas pelo motor + texto livre)
├── caixa.md                        ← entrada de pendências (Atalho do iPhone acrescenta aqui)
├── pendencias.md                   ← pendências já classificadas, por projeto e pessoais
├── revisao-pendente.md             ← fila de propostas aguardando aprovação
├── projetos/
│   └── heitor-docs/
│       ├── projeto.md              ← metadados (frontmatter) — fonte da verdade do projeto
│       ├── estado.md               ← onde parei / próximo passo / em aberto (~30 linhas)
│       ├── log/AAAA-MM-DD.md       ← automático, só acrescenta
│       ├── decisoes/               ← curado
│       ├── aprendizados/           ← curado
│       └── roadmaps/               ← rascunhos de roadmap semanal (IC)
└── .brain/                         ← estado interno do motor (saúde dos jobs); fora do Obsidian
```

`projeto.md` (exemplo de frontmatter; os campos exatos ficam para o builder):

```yaml
---
nome: Iniciação científica
repo: ~/Projects/heitor-docs
status: ativo            # ativo | pausado | arquivado
ritmo: semanal           # esperado mexer pelo menos 1x por ciclo
reuniao: terça           # opcional; ancora o ritual da semana
---
```

_Decisão do Claude:_ `projeto.md` é a fonte da verdade sobre os projetos (editável no
Obsidian e no celular). O `vaults.json` continua existindo só para dizer ao indexador quais
pastas indexar; o builder deve evitar duplicar informação entre os dois.

**Vaults de busca e migração** _(decisão do Claude, segue a decisão anterior "um vault por
projeto", que existe por corretude)_:
- Cada `projetos/<slug>/` vira **um vault de busca**, com índice próprio. Fontes: a pasta do
  projeto no vault central + as pastas de documentação do repo (como o `grupo03` já faz hoje).
- `save_note` e `review_decisions` passam a gravar em `projetos/<slug>/decisoes/`.
- As notas reais de `notes/dev-second-brain/` migram para
  `~/second-brain/projetos/dev-second-brain/decisoes/`. `notes/taskflow/` fica no repo como
  dado de teste do `npm run eval`, que continua medindo em cima dele.
- A regra de captura nos `CLAUDE.md` dos repos é substituída pelo hook global (7.5); o bloco
  antigo é removido para não haver dois mecanismos.

**Git no vault** _(decisão do Claude)_: `~/second-brain` é um repositório git **local, sem
remote**. O motor faz um commit depois de cada job que altera arquivos. É isso que sustenta
"o git desfaz erros" na atualização automática do `estado.md`. `.git/` e `.brain/` ficam
**fora** do `rclone bisync`.

### 7.2 O motor (notebook)

O motor é um **CLI `brain`** dentro deste repositório, reaproveitando `indexer.ts`,
`store.ts` e `notes.ts`.

**Agendamento: automações do Orca** _(decisão D1, aprovada pelo Heitor em 2026-12-02;
substitui os timers do systemd e o SMTP previstos antes)_. Os jobs com agente rodam como
`orca automations` (cron), com um **precheck** que chama o `brain` e só deixa o agente rodar
se houver novidade (economiza cota). E-mail via `orca gmail draft` + `send`; eventos via
`orca calendar create`. O Google já está conectado no Orca, então não há credencial nova.
O **systemd** fica só para o `rclone bisync`, que não usa agente. Troca assumida: as
automações só rodam com o Orca aberto; verificar se execuções perdidas rodam depois.
Descartados: systemd + `claude -p` + SMTP (exigiria credenciais próprias e não aparece no
Orca).

| Job | Quando | O que faz |
|---|---|---|
| `sync` | a cada 5 min | `rclone bisync` entre `~/second-brain` e o Dropbox |
| `caixa` | após cada sync com novidade | `claude -p` classifica as linhas novas da caixa: projeto, data, pessoal ou trabalho → `pendencias.md`; com data → Google Calendar |
| `painel` | 07:00 e após mudanças | Regenera as seções do `Início.md`: hoje, esfriando (último commit de cada repo × ritmo), pendências, revisão pendente, saúde |
| `ritual` | conforme `projeto.md` | Ritual da IC (7.4) |
| `resumo` | 12:00 e 19:00, **só se houver ação** | E-mail curto com o que pede atenção |

**E-mail centralizado** _(decisão do Claude)_: nenhum job envia e-mail sozinho. Todos
deixam mensagens numa fila (`.brain/fila-email`), e só o job `resumo` envia, no máximo uma
vez em cada horário (12h e 19h). Isso garante o teto de 2 por dia, contando os rituais. O
agente que já envia às 12h/19h pertence a outro projeto e não é mexido.

**Esfriando** = projeto `ativo` cujo último commit no repo (ou última entrada de log, o que
for mais recente) passou do `ritmo`. Vem do git: não depende de o Heitor anotar nada.

### 7.3 Contexto para os agentes

- **Claude Code:** hook `SessionStart` detecta o projeto pela pasta atual (casa com o `repo`
  dos `projeto.md`) e injeta o `estado.md` dele, mais as propostas pendentes de revisão daquele
  projeto, se houver ("tenho 3 propostas, aprova?").
- **Codex / agy / Copilot:** uma instrução **global** de cada CLI (por exemplo
  `~/.codex/AGENTS.md`), não nos repos: "no início, rode `brain estado`; se a pasta atual for
  um projeto registrado, ele imprime o estado". _(Decisão do Claude: assim nenhum repositório
  compartilhado ou de grupo é alterado.)_
- **Busca:** o servidor MCP existente (`search_notes`, `review_decisions`, ...) passa a
  indexar o vault central. Continua sendo a porta para "por que decidimos X?".
- **Economia de tokens:** o estado injetado é curto; a busca devolve primeiro trechos curtos
  e só depois o texto inteiro, se o agente pedir (progressive disclosure).

### 7.4 Ritual semanal da IC

Ancorado em `reuniao: terça` no `projeto.md`.

| Quando | O quê |
|---|---|
| **Quarta 07:00** | `claude -p` dentro de `~/Projects/heitor-docs` lê o último roadmap, os commits desde então e o log → escreve `roadmaps/semana-AAAA-MM-DD.md` no vault → aviso "rascunho do roadmap pronto, revise" entra na fila e sai no e-mail das 12h |
| **Sexta 12:00** | Se não houve commit na IC desde terça: e-mail "o plano era X; faltam 4 dias para a reunião" |
| **Segunda 19:00** | E-mail "amanhã tem reunião: feito / falta", gerado do log e dos commits |

_Decisão do Claude:_ o rascunho vai para o vault. Publicar no site da IC (os `.mdx` com
componentes React em `gh-pages/docs/roadmaps/`) continua sendo um passo pedido ao Claude
quando o Heitor quiser.

O mecanismo é genérico: qualquer projeto com `reuniao` ou `ritmo` pode ganhar o mesmo
ritual depois. A IC é o primeiro caso.

### 7.5 Log automático e revisão

- **Fim de sessão do Claude Code:** hook `SessionEnd` grava um resumo curto em
  `projetos/<slug>/log/AAAA-MM-DD.md` **e reescreve o `estado.md`**. _(Decisão do Claude:
  isso entra já na Fase 1. Sem um atualizador, o estado injetado envelheceria até a Fase 4,
  ou dependeria do Heitor, o que é anti-objetivo.)_
- **Workers do Orca:** o coordenador (`/orquestrar`) copia cada `worker_done` (Resultado,
  Arquivos, Verificação, Decisões) para o log do projeto. A skill fica em
  `~/orca/projects/orquestrate/skills/orquestrar` (outro repositório).
- **Revisão:** um job lê o log novo e gera propostas em `revisao-pendente.md`:
  - `estado.md` → atualizado direto, sem perguntar;
  - decisão ou aprendizado → proposta. O Heitor aprova no início da próxima sessão
    (via hook) ou marcando no Obsidian. Usa o `review_decisions` para checar duplicata.
- `/revisar` continua existindo como comando manual para revisar um período inteiro.

### 7.6 Saúde e falhas visíveis

- Cada job grava o resultado em `.brain/saude.json`; o painel mostra uma linha de saúde
  (último sync, último job ok, Ollama disponível).
- Falha que persistir por mais de um dia entra no e-mail de resumo.
- Sem Ollama ou sem `bge-m3`: a busca cai para a busca lexical (`lexical.ts`, já existente)
  e avisa, em vez de quebrar.

### 7.7 Privacidade

- As notas pessoais ficam no Dropbox, sem criptografia na primeira versão: com ela, o
  notebook também precisaria descriptografar. Reavaliar depois.
- `claude -p` envia trechos para a Anthropic, como já acontece ao usar o Claude Code.
- Embeddings e busca seguem locais.
- **Projetos de grupo ou de trabalho** (por exemplo `2026.1-Grupo03`, case de vaga):
  decidido pelo Heitor em 2026-12-02 que **nenhum projeto atual tem restrição**; todos podem
  sincronizar. O `projeto.md` mantém uma flag opcional `sincronizar: false` para casos futuros.

---

## 8. Fases

Cada fase entrega algo usável sozinha. A ideia é usar cada uma alguns dias antes de seguir.

| Fase | Entrega | Pronto quando |
|---|---|---|
| **0. Consertar** | `bge-m3` de volta, fallback lexical com aviso, linha de saúde | `search_notes` funciona; com o Ollama parado, a busca responde e avisa |
| **1. Base** | Vault central (git local), migração das notas, `projeto.md` dos projetos ativos, `estado.md`, painel "esfriando" no `Início.md`, hooks `SessionStart` (injeta o estado) e `SessionEnd` (log + reescreve o estado) | Abrir o Claude no `heitor-docs` já mostra o estado; fechar a sessão atualiza o estado; o painel lista os projetos esfriando com dias corretos |
| **2. Ritual da IC** | E-mail, rascunho de roadmap na quarta, cutucada na sexta, resumo na segunda | Uma semana inteira de ritual rodando sem o Heitor disparar nada |
| **3. Celular** | Dropbox + rclone + Remotely Save + Atalho + processamento da caixa + Google Calendar | Uma pendência falada à Siri aparece classificada no painel (e na agenda, se tiver data) |
| **4. Log e revisão** | `worker_done` → log, fila de revisão (decisões e aprendizados) | Uma sessão e uma Run do Orca geram log e propostas, aprovadas na sessão seguinte |
| **5. Multi-CLI e sugestões** | Instrução global + MCP no Codex e no agy; sugestões de melhoria por projeto no painel | O Codex começa sabendo o estado; o painel traz ao menos uma sugestão útil por semana |

**Ordem:** a base (1) atende os critérios 1 e 2 com o menor esforço. A IC (2) é a dor mais
urgente, porque a reunião é toda terça. O celular (3) vem depois porque exige mais
configuração e a captura atual (bloco de notas) não está bloqueando nada. Log e revisão (4)
dependem da base. Sugestões (5) dependem de existir acervo.

---

**Escopo do plano** _(decidido pelo Heitor em 2026-12-02)_: construir **todas as fases**,
orquestradas com `/orquestrar`, sem pausa para uso entre elas. O Heitor aprova o plano de
divisão antes de qualquer implementação e responde dúvidas durante a execução.

## 9. O que fica para o builder

- Campos exatos do `projeto.md` e formato das seções geradas no `Início.md` (preservando o
  texto livre que o Heitor escrever fora delas).
- Como enviar e-mail: primeiro verificar como o agente das 12h/19h já envia e reaproveitar;
  senão, SMTP do Gmail com senha de app (grátis).
- Como escrever no Google Calendar: avaliar reaproveitar a credencial e a lógica do
  `unb-prazos` versus a API direta; requisito de não duplicar eventos.
- Estratégia de conflito do `rclone bisync` (o celular e o motor podem editar o mesmo
  arquivo; `caixa.md` só recebe linhas acrescentadas).
- Prompts dos jobs de `claude -p` e limites de tamanho do `estado.md`.
- Ajustes na avaliação (`npm run eval`) para o vault novo.

## 10. Riscos

| Risco | Mitigação |
|---|---|
| Notebook desligado nos horários | `Persistent=true` nos timers; o celular continua capturando no Dropbox |
| Conflito de sincronização | `caixa.md` só recebe acréscimos; o motor só reescreve arquivos que ele gera |
| `claude -p` consumindo cota do plano | Jobs curtos e só quando há novidade; medir o uso na fase 2 |
| Remotely Save mudar os termos da versão gratuita | Dropbox está no plano gratuito hoje; confirmar na página oficial antes de configurar |
| Painel crescer demais e virar manutenção | Anti-objetivo explícito; cada seção nova precisa resolver uma dor observada |
