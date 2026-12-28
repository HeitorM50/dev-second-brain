# dev-second-brain

**Um centro de trabalho que toma a iniciativa**, no Obsidian, para você e para os seus agentes (Claude Code, Codex, Gemini, Copilot, os workers do Orca).

Quem toca vários projetos ao mesmo tempo conhece o problema: **tudo depende de lembrar de começar**. O projeto sem prazo esfria sem ninguém perceber, a sessão nova abre com "como a gente tinha parado?", a ideia do celular some no bloco de notas. Este sistema existe para você não precisar lembrar:

- **registra** o que aconteceu em cada projeto, sem você pedir;
- **sabe onde cada projeto parou** e entrega isso ao agente quando a sessão abre;
- **mostra o que fazer**: um painel com os projetos, o que está esfriando, as pendências e a agenda;
- **cutuca pelos canais que você já olha**: Google Calendar para datas, um e-mail curto (no máximo 2 por dia) para ações;
- **recebe pendências do celular**, falando com a Siri;
- **responde "por que decidimos X?"**, citando a nota de onde tirou (a busca semântica, que foi o começo do projeto).

> _"o que a gente decidiu sobre o banco no TaskFlow e por quê?"_ → o Claude Code consulta suas notas e cita a fonte.
> _(abrir o Claude Code na pasta de um projeto)_ → ele já começa sabendo onde você parou.
> _"Anotar pendência: entregar o relatório na sexta"_ (para a Siri) → aparece classificada no painel e na agenda.

A busca e os embeddings rodam **inteiramente na sua máquina**: sem chave de API, sem mensalidade, sem serviço externo na indexação.

---

**Sumário**

- [Parte 1 — O centro de trabalho](#parte-1--o-centro-de-trabalho): o que é, instalação, dia a dia, comandos
- [Parte 2 — A busca por dentro](#parte-2--a-busca-por-dentro) (técnico)
- [Parte 3 — A busca no dia a dia](#parte-3--a-busca-no-dia-a-dia) (sem jargão)

Para o mapa de decisões, o estado atual e o que fazer a seguir: [`docs/arquitetura.md`](docs/arquitetura.md). Para o raciocínio por trás do desenho: [`docs/superpowers/specs/2026-12-02-centro-de-trabalho-design.md`](docs/superpowers/specs/2026-12-02-centro-de-trabalho-design.md).

---

# Parte 1 — O centro de trabalho

## A ideia central

> **Os arquivos `.md` são a fonte da verdade. Todo o resto é derivado deles.**

O vault (`~/second-brain`) é uma pasta de arquivos de texto que o Obsidian abre. O índice da busca, o painel e os e-mails são **derivados** desses arquivos e podem ser refeitos. Se o motor quebrar, suas notas continuam lá, legíveis sem programa nenhum.

E uma regra de desenho que explica as outras: **o sistema nunca pode depender de você lembrar de abrir, rodar ou alimentar algo**. Foi exatamente isso que matou os hábitos anteriores. Por isso quase tudo aqui acontece por *gatilhos* (hooks, horários) e não por comandos que você precisa lembrar de digitar.

## O fluxo

```mermaid
flowchart LR
    subgraph ENTRADA["✍️ ENTRADAS (sem você lembrar)"]
        SES["sessão do<br/>Claude Code"]
        WRK["workers<br/>do Orca"]
        CEL["celular<br/>Atalho do iPhone"]
    end

    subgraph VAULT["📁 ~/second-brain (git local)"]
        LOG["log do dia"]
        EST["estado.md"]
        REV["propostas<br/>revisao-pendente.md"]
        ACE["acervo<br/>decisoes/ e aprendizados/"]
        CAI["caixa.md → pendencias.md"]
        PAI["Início.md<br/>(painel)"]
    end

    SES -- "hook ao fechar" --> LOG
    SES -- "hook ao fechar" --> EST
    WRK --> LOG
    LOG -- "captura → log → revisão" --> REV
    REV -- "você marca [x]" --> ACE
    ACE --> BUS["🔎 busca (MCP)"]
    EST -- "estado → sessão" --> PROX["próxima sessão<br/>já sabe onde parou"]
    EST --> PAI
    CEL --> CAI
    CAI --> PAI
    CAI -- "tem data" --> CAL["📅 Google Calendar"]
    PAI -- "avisos" --> MAIL["📧 e-mail 12h e 19h<br/>(só com ação)"]

    style VAULT fill:#1a3a52,stroke:#4a9eda,color:#fff
```

Lendo o diagrama em quatro frases:

1. **Captura → log → revisão → acervo.** Ao fechar uma sessão, um hook grava um resumo no log do dia. À noite, um agente lê o log novo e **propõe** decisões e aprendizados. Você aprova marcando `[x]` no Obsidian, e só então viram notas permanentes (e entram na busca).
2. **Estado → sessão.** Além do log, o hook reescreve o `estado.md` do projeto (onde parei, próximo passo, o que está em aberto). Na próxima vez que você abrir o Claude Code naquela pasta, ele recebe esse estado sozinho.
3. **Painel.** O `Início.md` junta tudo: projetos, o que está esfriando (sem commit ou log além do ritmo combinado), pendências, agenda de hoje e uma linha de saúde dos jobs.
4. **E-mail e calendário.** Datas viram eventos no Google Calendar. Avisos que pedem ação entram numa fila, e um único e-mail por horário (12h e 19h) leva tudo, **só se houver algo a fazer**.

### Por que cada decisão de captura é diferente

O sistema trata coisas diferentes de formas diferentes de propósito:

| O que | Como é tratado | Por quê |
|---|---|---|
| **Log do dia** | gravado automaticamente, só acrescenta | é matéria-prima barata; perder um pouco não dói |
| **`estado.md`** | reescrito automaticamente, **sem** pedir aprovação | muda toda sessão, e o git do vault desfaz qualquer erro |
| **Decisões e aprendizados** | viram **proposta**; você aprova | é o acervo permanente; sem curadoria, a busca se enche de ruído |
| **Pendências** | classificadas automaticamente | você só quer vê-las no lugar certo |

## O que roda sozinho

Depois de instalado, você não dispara nada disto:

| O que | Quando | Para que serve |
|---|---|---|
| Hook de **início** de sessão | ao abrir o Claude Code num projeto registrado | injeta o `estado.md` e as propostas pendentes |
| Hook de **fim** de sessão | ao fechar a sessão | grava o log do dia e reescreve o `estado.md` |
| `brain-painel` | todo dia às 07:00 | regenera as seções automáticas do `Início.md` |
| `brain-hoje` | de hora em hora, das 07:05 às 23:05 | agenda de hoje e amanhã no painel |
| `brain-caixa` | a cada 30 min, das 7h às 23h, se houver pendência nova | classifica a caixa; cria evento se tiver data |
| `brain-revisao-propor` | todo dia às 20:00, se houver log novo | propõe decisões e aprendizados |
| `brain-revisao-aplicar` | a cada 15 min | grava as propostas que você marcou `[x]` |
| `brain-roadmap` | todo dia às 07:30; só age depois da reunião do projeto | rascunha o roadmap da semana |
| `brain-progresso` | todo dia às 06:50, se houver commit ou log novo | marca no roadmap o que foi feito, com a prova |
| `brain-backup` | todo dia às 21:30 | cópia do vault com o histórico no Dropbox (7 últimas) |
| `brain-ritual-verificar` | 11:50 e 18:50 | põe na fila a cutucada (projeto parado no meio do ciclo) ou o resumo da véspera |
| `brain-resumo` | 12:00 e 19:00 | envia **um** e-mail com a fila, só se houver ação |
| `rclone-sync.timer` (systemd) | a cada 5 min | sincroniza o vault com o Dropbox, ponte para o iPhone |

Os `brain-*` são **timers do systemd** do seu usuário, um arquivo por job em `scripts/jobs.d/`. Cada um confere primeiro se há novidade e só então acorda o agente, que roda sem aba e sem ferramentas. O que o notebook perdeu desligado roda quando ele liga (menos o resumo por e-mail). `scripts/jobs.sh listar` mostra todos; `journalctl --user -u brain-painel` mostra o que um deles fez. O motivo dessa escolha está em [`docs/arquitetura.md`](docs/arquitetura.md), seção 5.

## Instalação

### O que você precisa ter

| Programa | Para quê | Se faltar |
|---|---|---|
| `node` e `git` | rodar o motor e versionar o vault | `sudo pacman -S nodejs npm git` |
| `ollama` + modelo `bge-m3` | transformar texto em vetor (busca) | `ollama pull bge-m3`. Sem ele a busca cai para o plano B, por palavras |
| `rclone` | sincronizar o vault com o celular | `sudo pacman -S rclone` |
| `orca` | agenda do Google e envio de e-mail | instale o Orca e registre o CLI no PATH |
| `claude` | os hooks e o servidor MCP | instale o Claude Code |

O instalador **confere** tudo isso, mas **não instala nada**: o que faltar vira um aviso com o comando para você rodar.

### Passo a passo

```bash
git clone https://github.com/HeitorM50/dev-second-brain.git
cd dev-second-brain
npm install

scripts/install.sh                                  # 1º: só simula, nada é alterado
scripts/install.sh --aplicar --email voce@exemplo.com   # 2º: aplica de verdade
```

**Sempre rode primeiro sem `--aplicar`.** O instalador mexe em configuração real (o `~/.claude/settings.json`, que já tem hooks de outras ferramentas, o systemd de usuário, as automações do Orca), então ele foi desenhado para o erro ser barato de ver e de desfazer:

| Garantia | O que significa na prática |
|---|---|
| **Simula por padrão** | sem `--aplicar`, ele só diz o que faria (`[faria]`) |
| **Idempotente** | rodar de novo não duplica nada; o que já está certo aparece como `[ok]` |
| **Backup de tudo que altera** | cada arquivo mudado ganha uma cópia `.bak-<data>` ao lado |
| **Não apaga o que é dos outros** | os hooks do Orca no `settings.json` continuam lá; o instalador só **acrescenta** os dele |
| **Reversível, com registro de propriedade** | o instalador anota em `~/.config/second-brain/instalacao.json` exatamente o que **ele** criou ou alterou (link, hooks, unidades com hash, automações, blocos, backups). `scripts/desinstalar.sh --aplicar` remove **só** o que está nesse registro |

O que ele faz, em ordem (cada passo imprime `[ok]`, `[faria]`, `[pulado: motivo]` ou `[aviso]`):

| # | Passo | Detalhe |
|---|---|---|
| 1 | Dependências | confere `node`, `git`, `ollama` com `bge-m3`, `rclone` e `orca` |
| 2 | Comando `brain` | link `~/.local/bin/brain` → `bin/brain` (não troca um link que já aponta para outro lugar) |
| 3 | Vault e migração | `brain init` cria `~/second-brain` com git local; `migrar.ts` copia as notas antigas. Os dois são idempotentes |
| 4 | E-mail | com `--email`, grava o destinatário em `~/second-brain/.brain/config.json`. **O e-mail nunca vai para o repositório** |
| 5 | Hooks do Claude Code | **mescla** os hooks do brain no `~/.claude/settings.json`, preservando as entradas existentes |
| 6 | Sincronização | copia as unidades do systemd e **só habilita o timer se o remoto do rclone existir** |
| 7 | Jobs agendados | cria e liga os timers `brain-*`; se houver um job de mesmo nome no Orca, desliga-o sem apagar |
| 8 | Outras CLIs | escreve um bloco entre marcadores na instrução global de cada CLI listada em `scripts/install/agents-global.paths`, sem tocar no resto do arquivo |
| 9 | MCP | confere se o `dev-second-brain` está no Claude Code; se não, imprime o comando para registrar |
| 10 | Resumo | o que foi feito e o que falta você fazer à mão |

> **Por que `settings.json` é mesclado e não sobrescrito?** Porque ele é compartilhado: o Orca grava os hooks dele ali. Perder uma entrada quebraria outra ferramenta sem aviso. A mescla lê o JSON, acrescenta só o que falta, **valida** o resultado e grava de forma **atômica** (arquivo temporário + renomear), então uma falha no meio nunca deixa o arquivo pela metade.

### O que só você pode fazer à mão

1. **Ligar o celular** (uma vez): criar o Dropbox, instalar o Remotely Save no Obsidian do iPhone, criar o Atalho "Anotar pendência" e configurar o remoto do `rclone`. Passo a passo em [`docs/guias/celular.md`](docs/guias/celular.md). Depois rode `scripts/install.sh --aplicar` de novo para o timer do sync ser habilitado.
2. **Reiniciar o Claude Code**, para ele ler os hooks novos.
3. **Deixar o Orca aberto**: agenda e e-mail passam por ele. Os outros jobs não dependem disso.
4. **Abrir `~/second-brain` como vault no Obsidian.**
5. **Registrar o servidor MCP**, se o passo 9 avisar. O comando que ele imprime é este:

```bash
claude mcp add -s user dev-second-brain -- \
  "$PWD/node_modules/.bin/tsx" "$PWD/src/mcp-server.ts"
```

### Desinstalar

```bash
scripts/desinstalar.sh              # simula
scripts/desinstalar.sh --aplicar    # desfaz
```

Desfaz o link do `brain`, os hooks, as unidades do systemd, as automações e os blocos nas instruções das outras CLIs, mas **só o que o instalador registrou**. O que já existia antes da instalação (o mesmo link, um hook idêntico, unidades iguais, uma automação com o mesmo nome, um arquivo que já tinha o bloco) nunca entra no registro e, portanto, nunca é removido. Antes de apagar qualquer arquivo ele faz backup (`.bak-<data>` ao lado). **Sem o registro, a desinstalação só lista o que faria e não remove nada.** **Nunca apaga o vault**: suas notas, o log e o estado ficam. O que você editou depois de instalar (uma unidade do systemd alterada, um link que aponta para outro lugar) também fica, com um aviso.

### Testar sem risco: `--home`

Os dois scripts aceitam `--home <pasta>`, que troca o seu HOME inteiro por uma pasta de teste. Foi assim que o instalador foi testado (`tests/instalador-*.test.ts`, com `orca`, `rclone`, `ollama`, `claude` e `systemctl` falsos no PATH). Com `--home`, o systemd e o Orca reais só são tocados se você definir `BRAIN_SYSTEMCTL` e `ORCA_BIN`.

```bash
scripts/install.sh --home "$(mktemp -d)"     # simulação completa num HOME descartável
```

## Uso no dia a dia

Quase nada. Esse é o objetivo. A rotina:

**De manhã.** Abra o `Início.md` no Obsidian (ou no celular). Ele diz o que tem hoje, quais projetos estão esfriando e se alguma automação quebrou. Não precisa rodar nada.

**Ao começar a trabalhar num projeto.** Abra o Claude Code na pasta dele. O estado é injetado sozinho; se houver propostas esperando aprovação, ele avisa ("tenho 3 propostas, aprova?"). Você pode começar direto de onde parou.

**Ao parar.** Feche a sessão. O hook grava o log e atualiza o estado em segundo plano. Nada a fazer.

**Revisar as propostas.** Abra `revisao-pendente.md` e marque `[x]` no que vale guardar (ou `[-]` no que deve ser descartado). Em até 15 minutos viram notas em `decisoes/` ou `aprendizados/`. Quando uma proposta se parece com uma nota que já existe, ela vem anotada.

**Pendência que surgiu longe do computador.** Use o Atalho do iPhone ("Anotar pendência"; funciona pela Siri, por um widget ou pelo botão de Ação). Se tiver data ("entregar o relatório sexta"), vai para o Google Calendar sozinha.

**Semana com reunião.** Se o projeto tem `reuniao: terça` no `projeto.md`, depois da reunião chega o aviso "rascunho do roadmap pronto, revise" (dentro do e-mail das 12h). Na véspera da próxima, o e-mail traz "feito / falta". Se não houve atividade no meio do ciclo, vem a cutucada.

**Projeto novo.** Peça ao Claude ("adiciona esse projeto ao meu segundo cérebro") ou rode:

```bash
brain projetos add meu-projeto --repo ~/Projects/meu-projeto --ritmo semanal --reuniao terça
```

**Perguntar o que já foi decidido.** Do jeito de sempre, em qualquer pasta, conversando com o Claude Code. Veja a [Parte 3](#parte-3--a-busca-no-dia-a-dia).

### Os comandos `brain`

`brain --help` lista todos (cada comando é um arquivo em `src/brain/commands/`). Normalmente você não os digita: os hooks e as automações é que os chamam. Eles existem para você inspecionar e consertar.

| Comando | O que faz |
|---|---|
| `brain init` | cria o vault e o git local (idempotente) |
| `brain projetos` · `projetos add <slug> --repo <caminho> [--nome N] [--ritmo R] [--reuniao D]` | lista ou registra projetos |
| `brain projetos status <slug> <ativo\|pausado\|arquivado>` | troca o status, atualiza o painel e faz o commit do vault |
| `brain conferir [slug] [--json] [--todas]` | compara o que o `estado.md` afirma com o git e o disco; só lê, nunca corrige ([detalhes](#-o-estado-ainda-é-verdade)) |
| `brain estado [slug] [--com-notas]` · `estado <slug> --set` | mostra o `estado.md` (do projeto da pasta atual, se omitir o slug) ou o reescreve com o texto do stdin; `--com-notas` acrescenta os títulos das decisões e o aviso da conferência |
| `brain log [slug] --titulo <t>` | acrescenta uma entrada ao log do dia (corpo no stdin) |
| `brain hook session-start` · `session-end` | os hooks do Claude Code |
| `brain painel` | regenera as seções automáticas do `Início.md` |
| `brain esfriando [--json]` | quais projetos ativos passaram do ritmo, e há quantos dias |
| `brain hoje` | agenda de hoje e amanhã no painel |
| `brain caixa tem-novidade` · `pendentes [--json]` · `aplicar` | a caixa de pendências do celular |
| `brain revisar tem-novidade` · `contexto <slug>` · `propor <slug>` · `aplicar` · `aprovar <id…>` · `descartar <id…>` | log → propostas → notas |
| `brain fila add --assunto <t>` · `fila [list]` | a fila de e-mail |
| `brain resumo [--enviar] [--dry-run]` | monta (e com `--enviar`, manda) o e-mail consolidado |
| `brain ritual status <slug>` · `precisa-roadmap` · `contexto <slug>` · `salvar-roadmap <slug>` · `verificar` | o ritual semanal |

Comandos do projeto (npm):

```bash
npm run ingest      # reconstrói os índices de todos os vaults de busca
npm run ask -- "pergunta"                    # busca em todos os vaults
npm run ask -- --vault taskflow "pergunta"   # busca em um só
npm run eval        # mede a qualidade da busca
npm run typecheck   # tsc --noEmit
npm test            # a suíte inteira
```

### Variáveis de ambiente úteis

| Variável | Efeito |
|---|---|
| `BRAIN_HOME` | onde fica o vault (padrão `~/second-brain`). **Todo teste usa uma pasta temporária** |
| `BRAIN_HOOKS_DISABLED=1` | desliga os hooks (usado internamente para o resumo da sessão não disparar outro hook) |
| `ORCA_BIN` | o executável do Orca que o instalador consulta para desligar os jobs antigos (padrão `orca`) |

### Se algo der errado

| Sintoma | O que fazer |
|---|---|
| O painel mostra um job com falha ou desatualizado | veja `~/second-brain/.brain/saude.json` e rode o comando do job à mão (`brain painel`, `brain caixa pendentes`, ...) |
| A Saúde mostra `estado-interno` com falha | um JSON de `.brain/` está inválido: `brain saude reparar` mostra o que se salva, sem alterar nada ([docs/estado-interno.md](docs/estado-interno.md)) |
| A busca responde "por palavras" e avisa | o Ollama está parado ou sem o `bge-m3`: `sudo systemctl start ollama` e `ollama pull bge-m3` |
| Sessão aberta e o estado não apareceu | a pasta não é de um projeto registrado (`brain projetos`), ou o Claude Code não foi reiniciado depois da instalação |
| Um job não rodou | `scripts/jobs.sh listar`; depois `journalctl --user -u brain-<job>` |
| O celular não sincroniza | `systemctl --user status rclone-sync.service` e o guia [`docs/guias/celular.md`](docs/guias/celular.md) |
| Quer voltar atrás | `scripts/desinstalar.sh --aplicar`; os backups `.bak-<data>` ficam ao lado dos arquivos alterados |

---

# Parte 2 — A busca por dentro

> Esta parte descreve o motor de busca semântica, que veio primeiro e continua sendo a base do acervo. O centro de trabalho (Parte 1) é o que alimenta e usa essa busca. Como as notas chegam até ela agora (vault central, hooks, revisão) está na Parte 1 e em [`docs/arquitetura.md`](docs/arquitetura.md).

## Visão geral

```
   suas notas .md          ⚙️ INDEXAÇÃO (esporádica)              🧭 índice
┌────────────────────┐   ┌──────────────────────────────┐   ┌──────────────────┐
│ notes/<vault>/     │   │ 1. varrer .md recursivamente │   │ data/vaults/     │
│ ~/Projects/x/docs/ │ → │ 2. fatiar por seção          │ → │   <vault>.json   │
│ qualquer pasta     │   │ 3. embeddar (Ollama, local)  │   │ texto + vetor    │
└────────────────────┘   │ 4. gravar                    │   └──────────────────┘
                         └──────────────────────────────┘            │
                                                                     ▼
   você, no terminal        💬 CONSULTA (a cada pergunta)     ┌──────────────────┐
┌────────────────────┐   ┌──────────────────────────────┐    │ similaridade de  │
│ "o que decidimos   │ → │ Claude Code → servidor MCP   │ ←  │ cosseno sobre    │
│  sobre o banco?"   │   │ → embedda a pergunta         │    │ todos os chunks  │
└────────────────────┘   │ → devolve os 5 mais próximos │    └──────────────────┘
         ▲               │ → Claude redige com citação  │
         └───────────────┴──────────────────────────────┘
```

Dois momentos distintos, e isso é o que torna o RAG viável: embeddar é lento (~1,1s por trecho), buscar é rápido (4ms). O trabalho pesado acontece **antes**, uma vez, e é reaproveitado.

## Stack

| Camada | Tecnologia | Por quê |
|---|---|---|
| Núcleo | TypeScript / Node (ESM, `tsx`) | Reaproveitável por qualquer interface futura |
| Embeddings | Ollama + `bge-m3` (1024 dim.) | Local, grátis, multilíngue — modelos só de inglês falham com notas em português |
| Índice | JSON por vault + varredura linear | Zero dependências, dados inspecionáveis; isolado atrás de `src/store.ts` |
| Interface / redação | Claude Code via **MCP** | Sem chave de API, disponível de qualquer pasta |

Dependências de produção: `@modelcontextprotocol/sdk` e `zod`. Só isso.

## Módulos

| Arquivo | Responsabilidade |
|---|---|
| `src/vaults.ts` | Lê `vaults.json`; resolve as pastas de cada vault e varre `.md` recursivamente |
| `src/indexer.ts` | Fatia, embedda e grava. **Módulo chamável** — usado pelo CLI e pelo servidor MCP, para que reindexar à mão e automaticamente rodem o mesmo código |
| `src/embed.ts` | Texto → vetor, via `POST localhost:11434/api/embeddings` |
| `src/concurrency.ts` | Pool de trabalhadores com limite de chamadas simultâneas |
| `src/lexical.ts` | Busca lexical (BM25 + fusão RRF) — implementada, hoje desligada por medição |
| `src/store.ts` | **Fronteira de armazenamento**: gravar, carregar, hash, caches, similaridade e busca |
| `src/frontmatter.ts` | Metadados das notas: data, status e decisões substituídas |
| `src/notes.ts` | Criação de notas a partir de conversa: slug seguro e escrita restrita ao vault |
| `src/mcp/ferramentas.ts` | As cinco ferramentas do servidor MCP |
| `src/mcp-http.ts` | Um servidor para todas as sessões, em 127.0.0.1 e com token. Liga com `scripts/mcp-servico.sh instalar`; `voltar` desfaz |
| `src/mcp-server.ts` | A entrada stdio: um processo por sessão |
| `src/ingest.ts` | CLI de indexação (casca fina sobre `indexer.ts`) |
| `src/ask.ts` | CLI de busca, para depuração |
| `src/eval.ts` | Avaliação da qualidade da busca |

Os módulos do centro de trabalho (`src/vault/*`, `src/brain/*`, `src/health.ts`) e os scripts de instalação estão no mapa de [`docs/arquitetura.md`](docs/arquitetura.md), seção 2.

`store.ts` concentra tudo que sabe onde os dados moram. Migrar para SQLite ou Postgres um dia significa reescrever esse arquivo e mais nada.

## O pipeline de indexação, passo a passo

**1. Varredura.** Cada vault declara pastas em `vaults.json`. A varredura é recursiva e ignora sempre `.git`, `node_modules`, `dist`, `build`, `.next`, `data` e pastas ocultas — além do que estiver em `exclude`.

**2. Fatiamento.** Em três etapas, nesta ordem:

| Etapa | Regra | Por quê |
|---|---|---|
| Cortar | nova seção a cada linha iniciada por `#` | uma seção é uma unidade de sentido |
| Fundir | trechos com menos de **120** caracteres entram no vizinho | título solto vira chunk inútil |
| Dividir | trechos com mais de **2.000** caracteres quebram em parágrafos, repetindo o título em cada pedaço | seções gigantes estouram a janela do modelo, e um vetor para 20 páginas vira uma média sem foco |

Cada trecho recebe uma primeira linha `Fonte: <caminho>` antes de ser embeddado.

**3. Embedding.** Cada trecho vira 1024 números via Ollama. Concorrência de **4** chamadas simultâneas (ajustável com `EMBED_CONCURRENCY`). Medido nesta máquina: 4 é o ponto ótimo, com ganho de ~1,5× sobre sequencial — o ganho é modesto porque embeddar é limitado por CPU, não por espera de rede.

Um trecho que falhe é registrado e pulado; o resto do índice é salvo.

**4. Gravação.** `data/vaults/<vault>.json`, com esta forma:

```json
{
  "model": "bge-m3",
  "sources": { "fileCount": 93, "maxMtimeMs": 1754... },
  "chunks": [
    { "vault": "...", "source": "docs/decisao.md", "text": "...", "hash": "a3f5...", "embedding": [0.34, ...] }
  ]
}
```

O `model` gravado existe para invalidar o cache se o modelo mudar — vetores de modelos diferentes não são comparáveis, e sem essa checagem o índice ficaria silenciosamente corrompido. O `sources` serve para detectar edições sem reler arquivo.

A pasta `data/` está no `.gitignore`: o índice é derivado das notas e reconstruível.

## Indexação incremental

Cada trecho carrega um **SHA-256 do seu texto**. Ao reindexar, só o que não está no cache é embeddado de novo.

| Situação | Custo real medido |
|---|---|
| Primeira indexação de 1.543 trechos | 28 min |
| Reindexar sem mudanças | 0,6s |
| Reindexar após editar uma nota | 0,5s |

## Consulta

A busca é **por varredura linear**: compara a pergunta com todos os trechos por similaridade de cosseno, ordena e devolve os melhores. Sem índice aproximado, sem banco.

Existe também um ranking lexical (BM25) combinável por *Reciprocal Rank Fusion*, hoje **desligado** — a medição mostrou que ele piora a profundidade da recuperação. Detalhes e números adiante.

```
carregar o índice do disco (32 MB, 1.543 trechos) ...... 150ms
calcular o cosseno contra todos os trechos ................ 4ms
```

O gargalo nunca foi a matemática — era ler o JSON. Por isso o servidor MCP mantém os índices carregados em memória entre chamadas, invalidando pela data de modificação do arquivo. **A partir da segunda pergunta, a busca custa 4ms.**

## Frescor automático

Antes de cada busca, o servidor MCP compara a contagem de arquivos e a data de modificação mais recente com o que está gravado no índice. Se mudou, reindexa aquele vault (incrementalmente) antes de responder.

Consequência prática: **você edita uma nota no editor e pergunta em seguida — não precisa rodar comando nenhum.** O `npm run ask` do terminal **não** faz isso; ele lê o índice como está.

## Ferramentas MCP expostas

| Ferramenta | Assinatura | Comportamento |
|---|---|---|
| `list_vaults` | — | Nomes dos vaults indexados |
| `search_notes` | `query`, `vault?`, `limit?`, `since?`, `until?` | Verifica frescor, embedda a pergunta e devolve os trechos mais próximos, com semelhança, termos em comum e origem. Sem `vault`, cruza todos |
| `save_note` | `vault`, `title`, `content` | Cria o `.md` em `projetos/<slug>/decisoes/` (ou na pasta `writeTo` de um vault do `vaults.json`), com front-matter, e indexa na hora |
| `review_decisions` | `vault`, `decisions[]` | Recebe até 10 decisões candidatas de uma conversa, embedda em paralelo e devolve as **notas distintas** mais próximas de cada uma. Não julga duplicata — reporta para o Claude ler |
| `add_vault` | `name`, `repo`, `fontes?`, `nome?`, `ritmo?`, `reuniao?` | Registra um projeto no vault central (`projetos/<slug>/projeto.md` e `estado.md`) e cria seu vault de busca, com as decisões em `projetos/<slug>/decisoes/`. Valida o repositório e as pastas de documentação. **Não altera nenhum arquivo do repositório do projeto** |

As descrições dessas ferramentas são parte do sistema, não documentação: é o texto delas que faz o Claude decidir quando acionar a busca e o que incluir numa nota. Mexer ali muda o comportamento.

O `review_decisions` desduplica **por arquivo**: pede à busca quatro vezes mais trechos do que vai mostrar e fica com o melhor de cada nota. Sem isso, uma nota longa ocuparia as duas vagas sozinha, e a resposta seria "as duas mais parecidas" apontando para o mesmo arquivo.

## Captura de fim de sessão

O `save_note` resolve *como* registrar, mas não *quando*. Na prática a decisão é tomada no meio do trabalho, o registro fica para depois, e depois nunca chega: o vault `grupo03` chegou a ter 1.543 trechos indexados e **zero** notas criadas por conversa.

A primeira solução foi uma regra escrita no `CLAUDE.md` de cada projeto, instalada pelo `add_vault`. Ela foi **substituída** em 2026-12-02, porque dependia de o Claude lembrar de seguir a regra e de você estar presente para aprovar na hora, e na prática não funcionou.

Hoje o registro é feito por **hooks globais do Claude Code**, que não dependem de ninguém lembrar e não tocam em repositório nenhum:

| Momento | O que acontece |
|---|---|
| Ao **abrir** a sessão | `brain hook session-start` descobre o projeto pela pasta atual e injeta o `estado.md` dele (e avisa se há propostas esperando aprovação ou frases que o repositório desmente) |
| Ao **fechar** a sessão | `brain hook session-end` devolve o controle na hora e, num processo destacado, resume a conversa com um modelo pequeno, grava o log do dia e reescreve o `estado.md` |

Do log, uma automação diária extrai **propostas** de decisão e aprendizado (`revisao-pendente.md`), cada uma conferida contra as notas que já existem (o mesmo mecanismo do `review_decisions`). Você aprova marcando `[x]`. A regra de ouro de antes continua valendo: **uma nota por decisão**, nunca uma nota-diário, porque um trecho que mistura assuntos gera um vetor no meio do caminho entre eles e não casa forte com pergunta nenhuma.

⚠️ **O que `npm run eval` não mede:** a captura. A suíte avalia busca, não registro; a captura é coberta pelos testes (`npm test`).

## Segurança da escrita

`save_note` só escreve na pasta declarada em `writeTo` e **recusa** se ela não existir na configuração — sem isso, uma anotação pessoal poderia acabar dentro do repositório de trabalho de um cliente.

O título vem do modelo e vira nome de arquivo, então é sanitizado: `NFD` + remoção de acentos, tudo que não é `[a-z0-9]` vira hífen, limite de 60 caracteres. Depois há uma segunda checagem confirmando que o caminho final está mesmo dentro da pasta do vault.

| Título | Arquivo gerado |
|---|---|
| `../../.ssh/authorized_keys` | `ssh-authorized-keys.md` |
| `/etc/passwd` | `etc-passwd.md` |
| `!!!???` | `nota.md` |

Fora deste repositório, o sistema escreve em três lugares, todos com cuidado: o **vault** `~/second-brain` (que é dele, com git local para desfazer), o `~/.claude/settings.json` e as instruções globais das outras CLIs (só pelo instalador, que faz backup, **acrescenta** em vez de sobrescrever e é reversível). Nenhum repositório de projeto é alterado.

## Qualidade da busca — medida, não estimada

`npm run eval` roda `eval/questions.json`: **39 perguntas** com nota correta esperada e **6 controles negativos**, cobrindo os três vaults — inclusive um com 1.543 trechos.

Baseline em 2026-08-14:

| Métrica | Valor | Leitura |
|---|---|---|
| Recall@1 | 69% | nota certa em primeiro |
| Recall@3 | 92% | |
| Recall@5 | **97%** | o trecho certo chega ao contexto do LLM |
| MRR | 0,799 | |
| Decisões revistas | 1/1 | notas superadas saem sinalizadas |
| Separação | −0,021 | ⚠️ ver abaixo |

A suíte cobre paráfrase sem palavra em comum, termo exato (identificadores e siglas), resposta em nota citada por link, busca cruzada sem vault declarado e controles negativos.

**A única falha de Recall@5** é uma pergunta de **contagem** ("quantas personas o projeto definiu?"). RAG é estruturalmente fraco em agregar — recupera trechos, não soma fatos. Limite conhecido, não bug.

### Por que a busca lexical está desligada

BM25 e fusão RRF estão implementados, mas desativados por padrão (`LEXICAL_WEIGHT=0`), porque a medição não sustentou a hipótese:

| Peso lexical (acervo de 2026-08-13) | Recall@1 | Recall@5 | MRR |
|---|---|---|---|
| **0** | 72% | **97%** | 0,819 |
| 0,3 | **75%** | 94% | 0,826 |
| 1,0 | 75% | 92% | 0,813 |

O BM25 melhora o topo e piora a profundidade — e **Recall@5 é o que manda**: se o trecho certo não entra nos 5 que vão ao contexto, o LLM não responde; sair em 1º ou 2º quase não muda nada.

Além disso, as perguntas por termo exato (`bge-m3`, `GOMS`, `MIN_CHUNK_LENGTH`) passaram todas com a semântica pura. Para religar e comparar: `LEXICAL_WEIGHT=0.3 npm run eval`.

### Limitação conhecida: a pontuação é ordinal

A similaridade **ordena resultados entre si; não mede relevância absoluta**. Não existe limiar universal, e o teto de falso positivo sobe com o tamanho do acervo:

| Escopo | Melhor falso positivo |
|---|---|
| vault pequeno (15 trechos) | 0,304 |
| vault grande (1.543) | 0,380 |
| todos os vaults (1.618) | **0,404** |

O pior acerto legítimo fica em 0,377 — ou seja, **nenhum corte numérico separa os dois grupos**, e a busca cruzada é o pior caso. Por isso quem julga relevância é o Claude, lendo o conteúdo: a descrição da ferramenta instrui a dizer "não encontrei registro" em vez de responder por coincidência de palavras, e a saída avisa quando nem o melhor resultado é forte.

Consequência direta no `review_decisions`: decisões **comprovadamente ausentes** do acervo ("adotar Kubernetes", "trocar para pnpm") pontuam ~0,52, acima do limiar de aviso. Não existe limiar de duplicata; a ferramenta mostra as notas vizinhas e o Claude lê.

### Limitação conhecida: o acervo compete consigo mesmo

Em 2026-08-14, gravar quatro notas legítimas derrubou o Recall@1 de 72% para 69% e o MRR de 0,816 para 0,797 — **sem uma linha da busca ter mudado**.

Medido tirando e recolocando as notas: **uma única pergunta se mexeu**, *"quem escreve a resposta final para o usuário?"*, do 1º para o 4º lugar. Os três trechos que passaram na frente vieram todos da nota nova, com **0% de palavras em comum** com a pergunta — o modelo entende "quem faz o quê entre o Claude e o Heitor" como o mesmo assunto de "quem escreve a resposta".

Isso é inerente a buscar por significado: quanto maior o acervo, mais vizinhos plausíveis cada pergunta tem. A defesa é o **Recall@5**, que segurou em 97%.

> **Como ler as métricas no futuro:** queda no Recall@1 depois de gravar notas é **esperada**, não regressão. Só investigue se o **Recall@5** cair.

⚠️ Pelo mesmo motivo, os números oscilam ±1 pergunta a cada edição de `docs/arquitetura.md`: o vault `dev-second-brain` indexa a pasta `docs/`, então escrever sobre as métricas muda o acervo medido. Este README fica na raiz e **não** é indexado.

## Front-matter: o que a busca semântica não deduz

Notas podem declarar metadados num bloco no topo. O `save_note` gera automaticamente; notas sem o bloco continuam funcionando.

```yaml
---
data: 2026-08-13
projeto: taskflow
tags: [banco, decisao]
status: ativo          # ou: superseded
superseded_by: nome-da-nota-nova
---
```

O bloco é **removido antes do embedding** — é metadado estruturado, não conteúdo.

**Filtro por data.** _"O que decidimos em julho?"_ é pergunta de data, não de significado: nenhum embedding responde isso de forma confiável. Os parâmetros `since` e `until` de `search_notes` recortam por `data` antes de ordenar. Notas **sem data declarada nunca são filtradas** — descartá-las faria um recorte de período esconder silenciosamente todo o acervo antigo.

**Decisões revistas.** Uma nota com `status: superseded` continua sendo recuperável — perguntas históricas ("por que escolhemos X na época?") têm resposta legítima nela — mas o resultado sai com alerta:

```
⚠️ DECISÃO REVISTA — esta nota foi substituída por "decisao-modelo-embedding".
Não a apresente como decisão vigente.
```

Sem isso, uma decisão revogada seria apresentada como se ainda valesse — a falha mais perigosa numa ferramenta de memória.

## Configuração de vaults

Há duas origens de vaults de busca, que `src/vaults.ts` junta: (1) cada projeto registrado no vault central (`~/second-brain/projetos/<slug>/`, com o repositório e as pastas de documentação extras declaradas no `projeto.md`), e (2) o `vaults.json` deste repositório, onde continua o `taskflow` (o dado de teste do `npm run eval`) e as entradas de antes da migração. O formato do `vaults.json`:

```json
{
  "vaults": {
    "meu-projeto": {
      "sources": ["/home/heitor/Projects/meu-projeto/docs", "notes/meu-projeto"],
      "exclude": ["CHANGELOG", "api-reference"],
      "writeTo": "notes/meu-projeto"
    }
  }
}
```

| Campo | Obrigatório | O que faz |
|---|---|---|
| `sources` | sim | Pastas que alimentam o vault. Relativas à raiz do projeto ou absolutas |
| `exclude` | não | Ignora qualquer caminho que contenha um destes trechos |
| `writeTo` | para usar `save_note` | Onde notas novas são criadas. Deve ser uma das `sources` |

## Comandos da busca

```bash
npm run ingest      # reconstrói os índices de todos os vaults
npm run ask -- "pergunta"                    # busca em todos os vaults
npm run ask -- --vault taskflow "pergunta"   # busca em um só
npm run eval        # mede a qualidade da busca
npm run eval -- --verbose
npm run typecheck   # tsc --noEmit
```

## Instalação da busca (o mínimo)

O jeito recomendado de instalar **tudo** é o `scripts/install.sh` da Parte 1. Para ligar só o servidor de busca, à mão:

```bash
sudo systemctl start ollama
ollama pull bge-m3
npm install
npm run ingest

claude mcp add -s user dev-second-brain -- \
  "$PWD/node_modules/.bin/tsx" "$PWD/src/mcp-server.ts"
```

Confira com `claude mcp list`: deve aparecer `✔ Connected`. Reinicie o Claude Code para as ferramentas ficarem disponíveis.

Os caminhos internos são ancorados na localização dos arquivos (`import.meta.dirname`), não no diretório de trabalho; por isso o servidor funciona chamado de qualquer pasta.

---

# Parte 3 — A busca no dia a dia

Sem jargão. Se a Parte 2 pareceu grega, comece por aqui. Isto cobre **perguntar e anotar conversando com o Claude Code**; o painel, o celular e os e-mails estão na Parte 1.

## O que essa ferramenta é, em uma frase

**Um caderno que você consulta falando.**

Você anota decisões dos seus projetos. Depois, quando esquecer por que fez algo, pergunta em português e recebe a resposta com a indicação de qual anotação veio.

## Por que ela existe

Daqui a três meses você vai olhar um pedaço de código e pensar *"por que diabos eu fiz assim?"*. A resposta existia na sua cabeça no dia da decisão e evaporou. Essa ferramenta é o lugar onde ela não evapora.

## A grande sacada: ela entende o que você quis dizer

Um `Ctrl+F` procura a palavra exata. Se você anotou *"vamos usar Tailwind"* e depois pergunta *"como a gente ia deixar o app bonito?"*, o Ctrl+F não acha nada — não há palavra em comum.

Essa ferramenta acha. Ela compara **significado**, não letras. Você não precisa lembrar como escreveu; basta perguntar do jeito que a dúvida veio à cabeça.

## Os três verbos que você precisa saber

Tudo se resume a isto:

### 1️⃣ ANOTAR — quando decidir algo

Você está trabalhando, toma uma decisão, e fala:

> **"anota que vamos usar Postgres em vez de Mongo, porque nossos dados são todos relacionais"**

Pronto. Vira um arquivo organizado, com data, o que foi decidido e o motivo. Você não escolhe nome de arquivo, não abre editor, não formata nada.

💡 **O mais importante:** sempre diga o **porquê**. "Usamos Postgres" não te ajuda em nada daqui a seis meses. "Usamos Postgres porque os dados são relacionais e descartamos Mongo por isso" te salva.

### 2️⃣ PERGUNTAR — quando esquecer algo

> **"o que a gente decidiu sobre autenticação no TaskFlow?"**
> **"por que não fomos de MongoDB mesmo?"**
> **"em quais projetos eu já usei Postgres?"**

A resposta vem junto com o nome da anotação de onde saiu, para você poder conferir.

E funciona **de qualquer pasta do computador**. Você pode estar mexendo em outro projeto e perguntar sobre este — não precisa vir até aqui.

### 3️⃣ EDITAR — quando quiser corrigir

As anotações são arquivos `.md` comuns. Abra no editor que quiser, mude o que quiser, salve. A ferramenta percebe sozinha na próxima pergunta.

**Não existe passo 4.** Não tem botão de sincronizar, não tem "atualizar índice", não tem nada para lembrar.

## E se você esquecer de anotar?

Esse era o furo da ferramenta, e foi o que mudou.

Anotar custava uma frase, mas ainda custava **lembrar**. Na vida real a decisão é tomada no meio do trabalho, você pensa "depois eu anoto", e depois não chega nunca.

Agora você não precisa lembrar. Em todo projeto registrado:

1. Ao **fechar** a sessão, um hook grava o resumo do que foi feito e atualiza o estado do projeto.
2. À noite, um agente lê esse resumo e **propõe** as decisões e aprendizados que valem guardar.
3. Você abre `revisao-pendente.md` no Obsidian e marca `[x]` no que quer guardar (e `[-]` no que não quer).
4. Em alguns minutos viram notas, com o motivo e o que foi descartado, e entram na busca.

Três coisas que ele **não** faz, de propósito:

- Não propõe mudança boba: renomear variável, corrigir typo, ajustar formatação.
- Não inventa. Se o dia não teve decisão nenhuma, não há proposta.
- Não junta tudo numa nota só de "resumo do dia": cada decisão vira um arquivo, senão a busca piora para todas.

Anotar na hora continua valendo: *"anota que decidimos X porque Y"* funciona sempre, sem esperar a revisão.

> Para isso funcionar num projeto, ele precisa estar **registrado**: *"adiciona esse projeto ao meu segundo cérebro"* (ou `brain projetos add`). É um pedido só, e não altera nada dentro do repositório dele.

## Onde ficam suas anotações

Em pastas normais do seu computador, como arquivos de texto que qualquer editor abre. **Nada fica preso na ferramenta.**

Tudo mora no vault `~/second-brain`, com uma pasta por projeto (`projetos/<nome>/`). Dentro dela ficam o `estado.md` (onde você parou), o `log/` (o que foi acontecendo), as `decisoes/` e os `aprendizados/`.

Cada projeto tem sua própria gaveta de busca, chamada de **vault**. Isso não é frescura organizacional: se tudo ficasse junto, perguntar *"por que escolhemos Postgres?"* traria a resposta de três projetos misturados, um deles tendo decidido o contrário. A resposta viria confusa ou errada.

## Passo a passo, por cenário

Ache o seu caso e siga a receita.

---

### 🅰️ Projeto que JÁ TEM documentação escrita

_Exemplo: um projeto com pasta `docs/`, ADRs, atas de reunião._

**Objetivo:** tornar o que já existe consultável, sem mexer em nada.

1. Abra o Claude Code **dentro do projeto**.
2. Diga: **"adiciona esse projeto ao meu segundo cérebro, a documentação está em `docs/`"**
3. Se ele avisar que são muitos arquivos, vá até o `dev-second-brain` e rode `npm run ingest`. Pode ir tomar um café — projeto grande leva minutos, e é só a primeira vez.
4. Pronto. Já pode perguntar: **"o que já foi decidido sobre autenticação aqui?"**

**Importante:** aponte para a pasta de documentação, não para a raiz do projeto. A raiz traz README de biblioteca e arquivos gerados, que sujam a busca.

**A partir daí:** você continua editando a documentação como sempre, no lugar de sempre. A ferramenta acompanha sozinha.

---

### 🅱️ Projeto que NÃO TEM documentação nenhuma

_Exemplo: um projeto antigo que só existe como código._

**Objetivo:** começar a acumular memória a partir de hoje, sem precisar parar para escrever documentação.

1. Abra o Claude Code dentro do projeto.
2. Diga: **"adiciona esse projeto ao meu segundo cérebro"** — sem pasta de documentação, ele cria só a gaveta de anotações.
3. Trabalhe normalmente. Quando decidir algo, diga: **"anota que decidi X porque Y"**
4. Depois de algumas semanas, você terá um histórico que nunca precisou "sentar para escrever".

**Não tente documentar o passado de uma vez.** Anote o que for surgindo. Vinte notas boas acumuladas valem mais que uma tentativa de documentar tudo que morre no terceiro dia.

---

### 🆕 Projeto começando do zero

_Exemplo: você acabou de rodar `git init`._

**Objetivo:** capturar as decisões de fundação, que são as mais caras de esquecer.

1. Crie o projeto normalmente.
2. Adicione ao segundo cérebro logo no começo: **"adiciona esse projeto"**
3. **Anote as decisões de base assim que tomá-las** — linguagem, banco, framework, estrutura de pastas. São justamente as que ninguém documenta e as que mais doem quando esquecidas.
4. Não precisa de mais nada para não depender de lembrar: os hooks globais já registram o que acontece nas sessões (veja "E se você esquecer de anotar?").

> As decisões de fundação são as que mais se esquece e as mais caras de reconstruir. Anotar "escolhi X em vez de Y por causa de Z" custa dez segundos no dia e economiza uma tarde daqui a um ano.

---

### 📝 Projeto que você quer ir documentando conforme trabalha

**Objetivo:** parar de precisar lembrar de anotar.

1. Adicione o projeto (cenários acima).
2. É só isso.

A partir daí, dentro daquele projeto, o sistema passa a:

- **abrir cada sessão já sabendo onde você parou** (o `estado.md` é injetado sozinho);
- **gravar o que foi feito** quando você fecha a sessão;
- **propor as decisões do dia** para você aprovar, em vez de depender de você lembrar de anotá-las;
- **consultar o que já foi decidido** quando você pergunta, evitando propor algo que você já descartou por um bom motivo.

**Já vale para projeto antigo.** Basta registrá-lo.

Nada disso escreve dentro do repositório do projeto: o `CLAUDE.md` dele não é tocado, nem o de projetos de grupo ou de cliente. Quem faz o trabalho são hooks globais, instalados uma vez só pelo `scripts/install.sh`.

---

### 🔀 Projeto de trabalho, com anotação que NÃO pode ir para o repositório

_Exemplo: código de cliente, e você quer anotar "essa arquitetura tem um problema sério" sem que vire commit._

**Isso já é o comportamento padrão** — não precisa fazer nada de especial.

Ao adicionar um projeto, duas coisas separadas são configuradas:

| | Onde fica | O que acontece |
|---|---|---|
| Documentação do projeto | no repositório dele | **só é lida**, nunca escrita |
| Suas anotações | em `~/second-brain/projetos/<projeto>/`, fora do repositório | é onde tudo que você anota vai parar |

As duas são consultadas juntas nas buscas. Suas anotações particulares nunca tocam o repositório do cliente.

---

### 🔎 Consultar sem lembrar de qual projeto era

Simplesmente **não diga o projeto**:

> **"em quais projetos eu já usei Postgres?"**
> **"onde eu já resolvi upload de arquivo grande?"**

A busca cruza todos os vaults e cada resposta diz de qual projeto veio. Útil para reaproveitar solução, e para lembrar que você já resolveu esse problema antes.

---

### 🔎 O estado ainda é verdade?

O `estado.md` é escrito numa hora e lido em outra. `brain conferir` compara as frases de "Onde parei" e "Em aberto" com o git e o disco, sem IA:

| Grau | Quer dizer |
|---|---|
| **contradiz** | um fato de agora torna a frase falsa ("`a.ts` segue sem commit", mas ele está no último commit) |
| **suspeito** | o fato enfraquece a frase, mas ela ainda pode ser verdadeira (há 5 commits depois do estado) |
| **não verificável** | a frase foi reconhecida, mas o git e o disco não conseguem julgá-la |

Só **contradiz** aparece sozinho: na abertura da sessão (até três frases) e numa linha do painel. Nada é corrigido automaticamente, e o comando não faz `git fetch`: "sem push" é julgado pelo que o clone já sabe do remoto.

Regra que erra demais fica desligada e só roda com `--todas`. Quem decide é `tests/conferir-precisao.test.ts`, que mede cada uma em frases que não serviram para escrevê-la.

---

### 🗑️ Parar de acompanhar um projeto

```bash
brain projetos status <nome> arquivado   # acabou
brain projetos status <nome> pausado     # volto depois
```

Nos dois casos ele deixa de aparecer como "esfriando" e de receber ritual, roadmap e sugestões, e os prazos da seção dele em `pendencias.md` saem de "Hoje" e do foco (continuam em `brain pendencias listar`). `arquivado` sai também da revisão, do wiki, do job de estado e do `brain conferir` geral. Para voltar, `ativo`.

Suas anotações em `~/second-brain/projetos/<nome>/` **continuam lá**, e a busca continua achando-as. Se quiser mesmo tirá-lo da busca, apague a pasta do projeto no vault (são as suas notas, então pense duas vezes) e o índice dele, `data/vaults/<nome>.json`.

---

## Usando com o Obsidian

O vault `~/second-brain` **é** um vault do Obsidian: é só abrir a pasta, sem converter nada. Os arquivos usam `[[links entre notas]]`, então o **grafo já aparece montado**, e o `Início.md` funciona como a página inicial.

Combina bem: você edita no Obsidian, salva, e a próxima pergunta já considera a mudança. O Obsidian vira o editor e o painel; o Claude Code vira a busca. No iPhone, o mesmo vault chega pelo plugin Remotely Save (guia em [`docs/guias/celular.md`](docs/guias/celular.md)).

> Os links servem para **você navegar**, não para a busca: ela compara significado, e um `[[link]]` é só texto para ela. Fazer a busca seguir os links chegou a ser construído e medido: não trouxe ganho nenhum neste tamanho de acervo, e ficou desligado.

## Uma rotina que funciona

- **Registre cada projeto** que você tocar. É o único passo manual: depois dele, o resto acontece sem você.
- **Comece a sessão pelo Claude Code dentro da pasta do projeto**, para o estado ser injetado.
- **Passe pelo `revisao-pendente.md` de vez em quando** e marque o que vale guardar.
- **Vai começar uma tarefa numa parte do código que não toca há tempo?** "o que eu já decidi sobre essa parte?"
- **Alguém te pergunta por que o sistema é assim?** Pergunte antes de responder de memória.
- **No meio do trabalho**, quando a decisão for grande demais para esperar a revisão: "anota aí o que decidimos e por quê"

## Duas coisas honestas

**1. Se nada for guardado, ela não serve para nada.** Não existe mágica: a ferramenta responde a partir do que foi escrito. Os hooks e a revisão reduzem muito o esforço, mas não eliminam você da conta: é você quem confirma o que vale guardar, e é você quem registra cada projeto.

**2. Ela pode trazer coisa que não responde sua pergunta.** A busca sempre devolve os trechos "mais parecidos", mesmo quando nenhum serve. O Claude foi instruído a perceber isso e dizer que não encontrou, mas confira a anotação citada quando a resposta parecer estranha. **É um caderno, não um oráculo.**

## Se algo der errado

| Sintoma | O que fazer |
|---|---|
| "não consegui gerar o vetor da pergunta" | O Ollama está desligado: `sudo systemctl start ollama` |
| Ele não acha uma nota que você sabe que existe | O projeto está registrado (`brain projetos`)? Rode `npm run ingest` |
| Respostas parecem desatualizadas | `npm run ingest` sincroniza tudo de uma vez. Para reconstruir do zero, apague `data/` antes |
| Quer ver a busca crua, sem o Claude no meio | `npm run ask -- "sua pergunta"` |

---

Desenvolvido por [@HeitorM50](https://github.com/HeitorM50).
