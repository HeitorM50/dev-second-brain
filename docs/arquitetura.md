# Mapa do dev-second-brain

Documento de acompanhamento do projeto. Responde quatro perguntas:

- **[Onde estamos e o que fazer agora](#1-onde-estamos)**
- **[Como o sistema funciona](#2-como-o-sistema-funciona)**
- **[O que já está pronto](#3-o-que-já-está-pronto)** · **[O que falta e as ideias](#4-o-que-falta--o-backlog)**
- **[Por que as coisas são assim](#5-decisões-tomadas-e-por-quê)**

Tem também **[como medimos a qualidade](#6-qualidade-como-medimos)**, os
**[experimentos que não deram certo](#7-experimentos-que-não-deram-certo)** e um
**[glossário](#8-glossário)** com todo termo técnico usado aqui.

_Última atualização: 2026-12-02_

---

## 1. Onde estamos

> **O centro de trabalho está construído; falta ligar e usar.**
> Em 2026-12-02 o projeto deixou de ser só uma busca de decisões e virou um **centro de
> trabalho que toma a iniciativa**: ele registra o que aconteceu, mostra o que fazer e
> cutuca pelos canais que você já olha (Obsidian, agenda, e-mail). Todas as fases do
> [design](superpowers/specs/2026-12-02-centro-de-trabalho-design.md) estão no código e
> testadas, exceto as sugestões de melhoria da Fase 5. **A próxima escolha não é de código: é rodar o instalador e usar por um mês.**

```mermaid
flowchart LR
    FEITO["✅ <b>PRONTO</b><br/><br/>Busca semântica + plano B<br/>Vault central e estado<br/>Hooks de sessão<br/>Painel e 'esfriando'<br/>Revisão do log<br/>Caixa do celular<br/>E-mail e ritual semanal<br/>Instalador"]
    AGORA["🎯 <b>AGORA</b><br/><br/>Instalar<br/>Usar por um mês<br/>Medir pela régua"]
    DEPOIS["🔭 <b>DEPOIS</b><br/><br/>Sugestões por projeto<br/>Contexto hierárquico<br/>Ingestão de docs grandes"]

    FEITO --> AGORA --> DEPOIS

    classDef feito fill:#2d5016,stroke:#7cb342,color:#fff
    classDef agora fill:#7a5c00,stroke:#ffc107,color:#fff
    classDef depois fill:#3d2a52,stroke:#a06fd6,color:#fff
    class FEITO feito
    class AGORA agora
    class DEPOIS depois
```

### Estado por frente

| Frente | O que significa | Estado |
|---|---|---|
| 🔓 **Alcance** | a ferramenta existe onde você trabalha | ✅ resolvido |
| 🔄 **Frescor** | o índice nunca responde com texto velho | ✅ resolvido |
| 🎯 **Busca** | encontrar o trecho certo | ✅ perto do teto, com plano B se o Ollama cair |
| 🧭 **Confiança** | saber quando algo foi decidido e se ainda vale | ✅ resolvido |
| ✍️ **Captura** | as notas existirem sem esforço | ✅ automática: hook de fim de sessão + caixa do celular |
| ⚡ **Iniciativa** | o sistema chamar você, e não o contrário | 🟡 construída; só vale depois de instalar |
| 🩺 **Saúde** | nada quebrar calado | ✅ cada job grava o resultado; o painel mostra |
| 🖥️ **Interface** | onde você lê tudo isso | ✅ o Obsidian (sem tela própria) |

### 🎯 O que fazer agora

Nenhuma peça de código está faltando. O que falta é **ligar** o sistema na sua máquina
e deixá-lo provar o valor:

| Passo | Comando ou guia | O que acontece |
|---|---|---|
| 1. Ver o que o instalador faria | `scripts/install.sh` | Só simula; nada é alterado |
| 2. Instalar | `scripts/install.sh --aplicar --email <seu endereço>` | Liga o `brain`, os hooks, as automações e o sync, com backup de tudo |
| 3. Ligar o celular | [`docs/guias/celular.md`](guias/celular.md) | Dropbox + Remotely Save + Atalho do iPhone (à mão, uma vez) |
| 4. Usar por um mês | — | O sistema trabalha; você só abre o Obsidian |
| 5. Medir | a régua abaixo | Decide o que merece ser construído em seguida |

**A régua de um mês** (proposta do design; ajuste se quiser):

- A iniciação científica tem trabalho em pelo menos 2 dias por semana além da terça, por
  4 semanas seguidas.
- As sessões em projetos registrados começam com o estado já carregado: "onde a gente
  parou?" deixa de ser a primeira pergunta.
- As pendências entram pelo atalho do celular, e não pelo bloco de notas.
- Nenhuma automação fica quebrada por mais de um dia sem você saber.

**Por que esperar um mês antes de construir mais?** Porque o que matou os hábitos
anteriores (o roadmap semanal, a captura por regra escrita) não foi falta de ideia, foi
depender de você lembrar. Só o uso real mostra se desta vez o sistema segura sozinho.

### O que deliberadamente NÃO fazer agora

| Não fazer | Por quê |
|---|---|
| Interface própria (Fase 2) | O Obsidian já é a interface e o Claude Code já responde perguntas. Construir tela agora adia o que de fato limita a ferramenta |
| Trocar JSON por banco | O JSON aguenta muito além do volume atual. Gatilhos na [seção 5](#quando-trocar-de-armazenamento) |
| Mais ajuste na busca | Duas tentativas seguidas foram reprovadas ([seção 7](#7-experimentos-que-não-deram-certo)) e o Recall@5 está perto do teto |
| Reagir a queda no Recall@1 | O acervo crescendo derruba o Recall@1 sozinho, sem nada ter piorado. Ver [seção 6](#o-acervo-compete-consigo-mesmo) antes de "consertar" |
| Gerar nota de commit do git | Commit não é decisão. Geraria ruído que afoga as notas boas |
| Religar a busca lexical como padrão | Ela hoje só entra como plano B quando o Ollama falha. Como segunda opinião da busca normal, foi medida e piorava |
| Adicionar seção ao painel "por precaução" | Cada seção nova precisa resolver uma dor observada; senão o painel vira manutenção |
| Criptografar o vault | Com criptografia, o notebook também precisaria descriptografar. Reavaliar depois do primeiro mês |
| Mandar mais e-mail | O teto é 2 por dia, e só quando há ação. E-mail demais é anti-objetivo |

---

## 2. Como o sistema funciona

### A ideia central

> **Os arquivos `.md` são a fonte da verdade. Todo o resto é derivado deles.**

Apagar o índice não perde nada — reconstrói com um comando. Apagar as notas perde tudo.
Isso mantém seus dados portáteis, legíveis sem programa nenhum e independentes de
qualquer banco, modelo ou fornecedor.

### O caminho da informação

```mermaid
flowchart LR
    N[("📁 suas notas .md<br/>em qualquer pasta")]

    subgraph IDX["⚙️ INDEXAÇÃO — automática, quando as notas mudam"]
        I1["fatiar em<br/>trechos"] --> I2["virar vetores<br/>Ollama, local"] --> I3["gravar"]
    end

    A[("🧭 índice<br/>data/vaults/")]

    subgraph BUSCA["💬 CONSULTA — a cada pergunta"]
        B1["sua pergunta<br/>vira vetor"] --> B2["achar os 5<br/>mais parecidos"] --> B3["Claude lê e<br/>responde citando"]
    end

    N --> I1
    I3 --> A --> B2

    style N fill:#2d5016,stroke:#7cb342,color:#fff
    style A fill:#1a3a52,stroke:#4a9eda,color:#fff
```

### O conceito que faz tudo funcionar: dois tempos separados

Transformar texto em vetor é **lento** (~1 segundo por trecho). Comparar vetores é
**instantâneo** (4 milissegundos para 1.543 trechos).

Se o trabalho pesado acontecesse a cada pergunta, a ferramenta seria inutilizável. Como
ele acontece **antes**, uma vez só, e o resultado é guardado, cada pergunta é barata.

É por isso que existe indexação separada da consulta. Não é detalhe de implementação —
é o que torna a coisa viável.

### O centro de trabalho: o que roda por cima da busca

A busca responde quando você pergunta. O centro de trabalho cuida do resto: **registrar o
que aconteceu, manter o contexto atual de cada projeto e avisar quando algo precisa de você**.
Ele não substitui a busca; alimenta o acervo que ela consulta.

```mermaid
flowchart LR
    subgraph ENTRADA["✍️ ENTRADAS — sem você lembrar"]
        S["sessão do<br/>Claude Code"]
        W["workers<br/>do Orca"]
        C["celular<br/>Atalho → caixa.md"]
    end

    subgraph VAULT["📁 VAULT CENTRAL ~/second-brain (git local)"]
        LOG["log/ do dia<br/><i>automático, só acrescenta</i>"]
        EST["estado.md<br/><i>reescrito sempre</i>"]
        REV["revisao-pendente.md<br/><i>propostas</i>"]
        ACE["decisoes/ e aprendizados/<br/><i>acervo curado</i>"]
        PEN["pendencias.md"]
        PAI["Início.md<br/><i>painel</i>"]
    end

    S -- "hook de fim" --> LOG
    S -- "hook de fim" --> EST
    W --> LOG
    C --> PEN
    LOG -- "agente propõe" --> REV
    REV -- "você aprova" --> ACE
    ACE --> BUSCA["🔎 busca (MCP)"]
    EST -- "hook de início" --> SES["próxima sessão<br/>já sabe onde parou"]
    EST --> PAI
    PEN --> PAI
    PEN -- "com data" --> CAL["📅 Google Calendar"]
    PAI -- "fila de e-mail" --> MAIL["📧 resumo 12h e 19h"]

    style VAULT fill:#1a3a52,stroke:#4a9eda,color:#fff
```

Cinco ideias sustentam o desenho. Cada uma tem a decisão correspondente na
[seção 5](#5-decisões-tomadas-e-por-quê):

1. **Captura automática, curadoria depois.** O log do dia é gravado sem pedir nada. Só o que
   vira *decisão* ou *aprendizado* passa por você, como proposta marcada com `[x]` no Obsidian.
2. **Estado é um resumo vivo, não um acervo.** O `estado.md` (~30 linhas: onde parei, próximo
   passo, o que está em aberto) é reescrito a cada sessão e injetado na próxima. Se errar,
   o git do vault desfaz. É isso que acaba com o "como a gente tinha parado?".
3. **O motor é o notebook; o celular só captura.** Tudo roda aqui, perto do Orca, do Ollama
   e dos repositórios. O iPhone acrescenta linhas a `caixa.md` e lê o painel.
4. **Canais que você já olha.** Datas vão para o Google Calendar; ações, para um e-mail
   curto (no máximo 2 por dia). Nenhum canal novo para lembrar de abrir.
5. **Nada quebra calado.** Cada job grava o resultado em `.brain/saude.json` e o painel
   mostra uma linha de saúde. Sem o Ollama, a busca cai para o plano B lexical e avisa.

### As peças de código

**Busca** (a base, anterior ao centro de trabalho):

| Arquivo | O que faz |
|---|---|
| `src/vaults.ts` | Descobre os vaults de busca: une os projetos do vault central ao `vaults.json` e encontra os `.md` de cada um |
| `src/frontmatter.ts` | Lê os metadados do topo das notas (data, status) |
| `src/indexer.ts` | Fatia, transforma em vetores e grava. Usado pelo CLI e pelo servidor. Uma falha passageira de embedding não apaga o que já estava indexado |
| `src/embed.ts` | Fala com o Ollama para transformar texto em vetor |
| `src/concurrency.ts` | Faz várias chamadas ao Ollama em paralelo, com limite |
| `src/store.ts` | **Onde os dados moram.** Gravar, carregar, comparar, buscar |
| `src/notes.ts` | Cria notas novas a partir da conversa, com nome de arquivo seguro |
| `src/lexical.ts` | Busca por palavras (BM25). Desligada como reforço da busca ([seção 7](#7-experimentos-que-não-deram-certo)), mas é o **plano B** quando o Ollama cai |
| `src/health.ts` | Registra o estado de cada componente em `.brain/saude.json`; é de onde o painel tira a linha de saúde |
| `src/vault/estado-interno.ts` · `src/vault/json-interno.ts` | Os JSON de `.brain/`: trava, política e reparo de cada um. Tabela completa em [estado-interno.md](estado-interno.md) |
| `src/revisao-similares.ts` | "Quais notas já falam disto?", agrupado por arquivo. Usado pelo `review_decisions` e pela revisão do log |
| `src/mcp/ferramentas.ts` | As ferramentas que os agentes usam |
| `src/mcp-http.ts` · `src/mcp-server.ts` | As duas entradas: um serviço único (medido com 7 sessões: 149 MB) ou um processo por sessão (669 MB) |
| `src/ingest.ts` · `src/ask.ts` · `src/eval.ts` | Comandos de terminal |
| `src/links.ts` | Experimento desligado |

**Vault** (`src/vault/*`: tudo que lê e escreve o vault central; nenhum módulo daqui fala com o Ollama):

| Arquivo | O que faz |
|---|---|
| `paths.ts` | Onde fica cada coisa (`BRAIN_HOME`, `projetos/<slug>`), com validação do slug contra *path traversal* |
| `projects.ts` | Lê e cria os `projeto.md`; descobre o projeto a partir da pasta atual |
| `frontmatter.ts` | O mínimo de YAML que os `projeto.md` e as propostas precisam |
| `init.ts` | Cria a estrutura do vault (idempotente) |
| `git.ts` | Repositório git **local** do vault e `commitVault`, que fecha cada mudança do motor |
| `lock.ts` | Trava entre processos (`mkdir` atômico), para dois jobs não corromperem o mesmo arquivo |
| `estado.ts` · `log.ts` | O `estado.md` (gravação atômica, com limite de linhas) e o log do dia (só acrescenta) |
| `transcript.ts` | Lê a conversa gravada pelo Claude Code e separa só a fala do usuário e do assistente |
| `atividade.ts` | Última atividade de cada projeto (git do repo ou log do vault) e quem está "esfriando" |
| `painel.ts` | Escreve as seções automáticas do `Início.md` entre marcadores, sem tocar no seu texto |
| `revisao.ts` | Propostas em `revisao-pendente.md`: gera, lê o que você marcou e grava as notas aprovadas |
| `caixa.ts` | A caixa de pendências do celular, as pendências classificadas e os eventos do Calendar (sem duplicar) |
| `pendencias.ts` | Parser e escrita atômica de `pendencias.md` (IDs estáveis, marcadores `➕`/`✅`, mesma trava `"caixa"` da automação do celular) |
| `agenda.ts` | Leitura do Google Calendar via Orca (`--from`/`--to`) e cache local em `.brain/agenda-cache.json` |
| `fila.ts` | A fila de e-mail, o destinatário (`.brain/config.json`) e o controle de envios por dia |
| `ritual.ts` | O ciclo semanal ancorado no dia da reunião do projeto |

**CLI e hooks** (`src/brain/*`; `bin/brain` é o executável):

| Arquivo | O que faz |
|---|---|
| `cli.ts` | Descobre sozinho os comandos em `commands/` (cada um exporta `description` e `run`), então um comando novo é só um arquivo novo |
| `commands/conferir.ts` | **Confere o `estado.md` contra o git e o disco.** As regras ficam em `src/vault/conferir.ts` e as consultas, só de leitura, em `src/vault/conferir-fatos.ts` |
| `commands/hook.ts` | **Os hooks do Claude Code.** `session-start` injeta o `estado.md` do projeto da pasta atual, com as frases que o repositório desmente; `session-end` dispara, em segundo plano, o resumo da sessão que grava o log e reescreve o estado |
| `commands/painel.ts` · `esfriando.ts` · `hoje.ts` | O painel, a lista de projetos parados e a agenda de hoje e amanhã |
| `commands/caixa.ts` · `revisar.ts` · `ritual.ts` · `fila.ts` · `resumo.ts` | Os pedaços que as automações chamam: caixa do celular, revisão do log, ritual semanal, fila e envio do e-mail |
| `commands/init.ts` · `projetos.ts` · `estado.ts` · `log.ts` | Uso direto no terminal: criar o vault, registrar projetos (`projetos --json` lista em JSON), ler e escrever o estado e o log |
| `commands/pendencias.ts` · `agenda.ts` | Interface JSON do motor para o painel no Obsidian: CRUD de `pendencias.md` e consulta de agenda com fallback para cache |

**Automações e instalação** (`scripts/*`):

| Arquivo | O que faz |
|---|---|
| `jobs.sh` + `jobs.d/*.job` | Um timer do systemd por job: instala, troca, remove e roda. Um agente por vez, com limite de memória e de tempo |
| `backup-vault.sh` | Cópia diária do vault com o histórico e do `.brain/` no Dropbox, sem conversas importadas |
| `install.sh` · `desinstalar.sh` | Ligam e desligam tudo na máquina: simulam por padrão, fazem backup e não apagam o que é seu |
| `install/mesclar-hooks.ts` | Acrescenta os hooks do brain ao `~/.claude/settings.json` **sem perder** os que já existem (por exemplo, os do Orca) |
| `install/claude-hooks.json` | O modelo dos hooks; o instalador troca `<CAMINHO_DO_REPO>` pelo caminho real |
| `install/rclone-*` | Unidade e timer do systemd e o filtro do `rclone bisync` (sincronização com o celular) |
| `migrar.ts` | Copia as notas antigas (`notes/`) para o vault central, uma vez |

> Tudo que sabe **onde os dados da busca estão guardados** vive em `store.ts`. Trocar JSON
> por um banco um dia significa reescrever esse arquivo e mais nada. Do mesmo modo, tudo
> que sabe **onde o vault está** vive em `src/vault/paths.ts`.

### Comandos JSON para o painel interativo

Para manter o motor como único escritor dos arquivos `.md` do vault, o plugin do Obsidian lê e grava dados estruturados chamando o CLI `brain` com `--json`:

| Comando | O que faz |
|---|---|
| `brain projetos --json` | Lista os projetos registrados (`slug`, `nome`, `status`, `repo`, `ritmo`, `reuniao`) |
| `brain pendencias listar --json [--todas]` | Lê `pendencias.md` agrupado por seção `##`, com IDs estáveis de 16 hex; omite concluídas por padrão |
| `brain pendencias adicionar --categoria <c> --texto <t> [--prazo AAAA-MM-DD] [--hora HH:MM] --json` | Acrescenta uma pendência com marcador `➕ AAAA-MM-DD` (criando a seção se necessário), sob a trava `"caixa"`, e faz commit no vault |
| `brain pendencias concluir --id <id> --json` | Marca `- [x]` e acrescenta `✅ AAAA-MM-DD`, fazendo commit no vault (código `1` se o ID não existir) |
| `brain pendencias remover --id <id> --json` | Remove a linha de `pendencias.md` e faz commit no vault (código `1` se o ID não existir) |
| `brain agenda --json [--de AAAA-MM-DD] [--ate AAAA-MM-DD]` | Busca eventos no Orca (padrão: mês atual) e grava em `.brain/agenda-cache.json`; em falha, devolve `origem: "cache"` ou `"indisponivel"` com código `0` |

---

## 3. O que já está pronto

### Você consegue, hoje

| Capacidade | Como se usa |
|---|---|
| Perguntar sobre decisões passadas | conversando, de qualquer pasta do computador |
| Registrar uma decisão | *"anota que decidimos X porque Y"* |
| Adicionar um projeto novo | *"adiciona esse projeto ao meu segundo cérebro"* |
| Buscar em um projeto ou em todos | dizendo o projeto, ou não dizendo |
| Perguntar sobre um período | *"o que decidimos em julho?"* |
| Editar notas no editor | a busca acompanha sozinha, sem comando |
| **Fechar o dia sem perder nada** | não precisa fazer nada: ao fechar a sessão, o hook grava o log do dia e reescreve o `estado.md`. Decisões e aprendizados viram propostas para você aprovar |
| **Abrir uma sessão já sabendo onde parou** | abrir o Claude Code na pasta de um projeto registrado: o `estado.md` dele é injetado sozinho |
| **Ver o que fazer** | abrir o `Início.md` no Obsidian: projetos, o que está esfriando, pendências, agenda e saúde |
| **Anotar uma pendência do celular** | falar com a Siri ou usar o Atalho; a linha cai em `caixa.md`, e o motor classifica e, se tiver data, agenda |
| **Receber a iniciativa do sistema** | no máximo 2 e-mails por dia, só com ação (rascunho de roadmap pronto, projeto parado, reunião amanhã) |

### Por baixo

| Recurso | O que resolve |
|---|---|
| **Vaults por projeto** | Sem isso, "por que Postgres?" traria um projeto que adotou e outro que descartou, na mesma resposta |
| **Vault central** | A pasta `~/second-brain`, aberta no Obsidian: um lugar só com uma subpasta por projeto, o painel e a caixa. Tem git local, sem remote |
| **`estado.md`** | O resumo vivo de um projeto em ~30 linhas: onde parei, próximo passo, o que está em aberto. É o que você lê no painel e o que o agente recebe ao abrir a sessão |
| **Hook** | Um comando que o Claude Code roda sozinho em certos momentos (abrir ou fechar uma sessão). É assim que o registro acontece sem você pedir |
| **Job agendado** | Um timer do systemd que chama `scripts/jobs.sh rodar <job>`. Confere se há novidade antes de acordar o agente |
| **Precheck** | O teste rápido que roda antes do agente: se não há novidade, o agente nem acorda e não gasta cota |
| **Caixa** | O `caixa.md`: onde as pendências caem cruas, vindas do celular, antes de serem classificadas |
| **Ritual** | O ciclo semanal de um projeto com reunião: rascunho do roadmap, cutucada no meio e resumo na véspera |
| **Indexação incremental** | Editar uma nota custa 0,5s em vez de reprocessar tudo |
| **Frescor automático** | O índice se atualiza antes de responder; nunca devolve texto velho |
| **Front-matter** | Data e status nas notas: habilita filtro por período e alerta de decisão revista |
| **Escrita restrita** | Notas suas nunca são gravadas dentro do repositório de um cliente |
| **Captura por hook** | O hook de fim de sessão (`brain hook session-end`) faz o registro acontecer sem você pedir. Substituiu a regra escrita no `CLAUDE.md` |
| **Revisão antes de gravar** | `review_decisions` mostra as notas parecidas que já existem, para não encher o acervo de repetição |
| **Prova de qualidade** | 39 perguntas com gabarito; toda mudança na busca é medida |

**Vaults de busca:** `taskflow` (15 trechos, dado de teste do eval, ainda no `vaults.json`) e
um por projeto registrado no vault central (`dev-second-brain`, `grupo03`, ...). Cada
`projetos/<slug>/` do `~/second-brain` vira um vault de busca automaticamente.

**Captura ligada em:** todo projeto registrado no vault central, pelo hook global. Para
registrar um projeto novo: `brain projetos add <slug> --repo <caminho>`.

---

## 4. O que falta — o backlog

Ordenado por **quanto destrava**, não por quanto é interessante.

### ✍️ Captura

| | Ideia | O que é |
|---|---|---|
| ✅ | **Captura de fim de sessão** | Feita em 2026-08-14 com uma regra no `CLAUDE.md`; **substituída em 2026-12-02** pelo hook global de fim de sessão, que grava o log sem depender de ninguém lembrar |
| ✅ | **Captura pelo celular** | Atalho do iPhone → `caixa.md` → classificação automática |
| ⬜ | **Ingestão de fontes extensas** | Apontar para documentação grande e quebrar em várias notas temáticas. Continua no catálogo, sem urgência |
| ✅ | **Importar conversas do Claude e do ChatGPT** | Feita em 2026-12-22. `brain importar arquivo <zip|json|txt>` lê o export oficial (ChatGPT: árvore `mapping` seguida do `current_node` à raiz; Claude: `chat_messages`) ou um dump de memória e grava cada conversa em `raw/<origem>/<AAAA-MM>/`, fora de `projetos/` e portanto fora da busca. Um cursor em `.brain/import/` evita reimportar; conversa curta é descartada sem LLM. `scripts/importar-headless.sh` faz a triagem com haiku (sem tools), uma conversa por chamada, e `brain importar aplicar` só aceita item cujo **trecho literal** existe na conversa. O que passa vira **proposta** na fila de revisão; o que é sobre o Heitor vai para o projeto `pessoal` (`ritmo: livre`). Falta validar contra um export real |

### 🧭 Confiança e organização

| | Ideia | O que é |
|---|---|---|
| ✅ | **Vault automático pelo diretório** | Resolvido para o Claude Code: o hook descobre o projeto pela pasta atual |
| 🔭 | **Sugestões de melhoria por projeto** | Parte da Fase 5 do design que ainda não tem código: o painel propor uma ideia útil por semana. Depende de existir acervo, então só depois do primeiro mês |
| ✅ | **Wiki de síntese por projeto** | Feita em 2026-12-21. Páginas por tema em `projetos/<slug>/wiki/`, compiladas por LLM a partir de `decisoes/` e `aprendizados/`, com cada afirmação citando a nota de origem. Responde as perguntas de visão geral que a busca por trecho não junta. `brain wiki precisa|contexto|gravar` + automação diária `brain-wiki` |
| 🔭 | **MCP remoto (ChatGPT, claude.ai, celular)** | Servidor HTTP (Streamable HTTP) atrás de um túnel no notebook, com OAuth de um usuário só. Planejado em 2026-12-21 (Fase C) |
| ⬜ | **Contexto hierárquico no trecho** | Cada trecho carregar o caminho completo de títulos (`Decisão banco > Alternativas > MongoDB`) |

### 🖥️ Interface

| | Ideia | O que é |
|---|---|---|
| ⬜ | **Aplicativo local** | Tela própria com campo de busca. **Rebaixado a opcional**: o Claude Code já cumpre esse papel |

### 🗄️ Descartados por medição ou por análise

| Ideia | Por que saiu |
|---|---|
| Busca lexical (BM25) | Construída e medida: piorava o Recall@5 ([seção 7](#7-experimentos-que-não-deram-certo)) |
| Expansão por grafo | Construída e medida: nenhum ganho no tamanho de acervo atual |
| Peso por recência | A ordenação natural já coloca a decisão vigente acima da revista, sem ajuda |
| Reranking | Complexidade alta para ganho marginal neste volume |
| Notas a partir de commits do git | Commit não é decisão; geraria ruído demais |
| Postgres + pgvector | Só faria sentido com interface web; o app local não precisa |

---

## 5. Decisões tomadas e por quê

Registradas para não serem rediscutidas do zero. Cada uma tem a alternativa descartada.

| Tema | Decisão | Por quê | Descartado |
|---|---|---|---|
| **Fonte da verdade** | arquivos `.md` | portáteis, legíveis, versionáveis; o índice é descartável | guardar o conteúdo dentro de um banco |
| **Modelo de embedding** | `bge-m3` (local, Ollama) | multilíngue; o anterior era treinado em inglês e falhava com português | `nomic-embed-text`, API da OpenAI |
| **Onde guardar o índice** | arquivo JSON por vault | zero dependências, dados inspecionáveis, matemática visível | SQLite vetorial, Postgres |
| **Como buscar** | similaridade de cosseno, varredura linear | 4ms para 1.543 trechos — simplicidade sem custo | índice aproximado |
| **Quem redige a resposta** | o próprio Claude Code, via MCP | sem chave de API, sem custo extra, disponível em qualquer pasta | API paga, modelo local de geração |
| **Organização** | um vault por projeto | isolamento é questão de **corretude**, não de arrumação | tudo num índice só |
| **Interface** | conversa no terminal | já existe e funciona; app fica opcional | app web, Electron, Tauri |
| **Captura** _(superada em 2026-12-02)_ | regra escrita no `CLAUDE.md`, instalada pelo `add_vault` | zero código, testável na hora; o gatilho fica em sinais que o Claude consegue observar | hook do Claude Code, na época adiado. **Hoje é ele que vale**, veja a tabela abaixo |
| **Formato da nota** | uma nota por decisão | um trecho que mistura assuntos não casa forte com pergunta nenhuma | nota-diário de sessão |
| **Duplicatas** | mostrar as notas vizinhas e deixar o Claude julgar | medido: decisão ausente do acervo ainda pontua ~0,52 — não existe limiar que separe | limiar automático de duplicata |

**Centro de trabalho** (decididas em 2026-12-02; o raciocínio completo está no
[design](superpowers/specs/2026-12-02-centro-de-trabalho-design.md)):

| Tema | Decisão | Por quê | Descartado |
|---|---|---|---|
| **Onde roda o motor** | o notebook; o celular só captura e lê | o motor precisa enxergar o Orca, o Ollama e os repositórios, que só existem aqui | rodar na nuvem (não veria os repos sem push e levaria dados pessoais para o GitHub); e-mail como única ponte (sem painel no celular) |
| **Onde ficam as notas** | vault central `~/second-brain`, uma pasta por projeto (`projeto.md`, `estado.md`, `log/`, `decisoes/`, `aprendizados/`) | as notas espalhadas dentro dos repositórios não eram lidas por ninguém; o painel e o celular precisam de um lugar só | manter `notes/` em cada repo; um vault de busca por repositório |
| **Versionar o vault** | git **local, sem remote**; o motor faz um commit depois de cada mudança | é o que sustenta "o git desfaz erros" no `estado.md`; sem remote, nada pessoal vai para o GitHub | vault sem versionamento; repositório privado no GitHub |
| **Quem manda no registro de projetos** | o `projeto.md` de cada projeto; o `vaults.json` fica só para o indexador e para o dado de teste do eval | editável no Obsidian e no celular, e uma informação em dois lugares sempre diverge | `vaults.json` como fonte única; duplicar nos dois |
| **Captura** | automática; a curadoria vem depois. O hook de fim de sessão grava o log; a revisão transforma o log em propostas | aprovar na hora dependia de você estar presente, e não aconteceu (a regra no `CLAUDE.md` do grupo03 rendeu zero notas). **Substitui a captura por regra escrita** | a regra no `CLAUDE.md` dos repositórios, que ficou superada |
| **O que precisa de aprovação** | `estado.md` é reescrito **sem** aprovação; decisões e aprendizados entram **com** aprovação | o estado é refeito a cada sessão e o git desfaz o erro; o acervo permanente precisa de curadoria, senão a busca se enche de ruído | aprovar tudo (você vira o gargalo); não aprovar nada (o acervo apodrece) |
| **Contexto para os agentes** | Claude Code: hook global que injeta o `estado.md` do projeto da pasta atual. Outras CLIs (Codex, agy, Copilot): uma instrução **global** de cada uma ("rode `brain estado`") | economiza tokens (~30 linhas em vez de reler o repositório) e não altera nenhum repositório, nem os de grupo ou de trabalho | uma regra dentro de cada repositório; injetar o vault inteiro |
| **MCP ou CLI** | MCP para os agentes **em conversa**; CLI `brain` para automações e hooks | o custo de token vem do que entra no contexto, não do transporte; hooks e timers são scripts e chamam CLI com naturalidade | tudo por MCP; tudo por CLI |
| **Quem agenda os jobs** | o **systemd do usuário** (desde 2026-12-26), com `scripts/jobs.sh`. As tarefas de IA seguem sem aba e sem ferramentas: `claude -p` responde, o motor confere e grava | cada execução tem resultado de verdade, o horário perdido roda ao ligar e a memória tem limite. Troca assumida: os jobs somem da tela do Orca; quem avisa é a Saúde | automações do Orca (usadas até então): para não abrir aba, todo job terminava em `exit 1`, e o histórico mostrava "pulado" tanto no sucesso quanto na falha |
| **Wiki de síntese** | páginas regeradas por inteiro pelo LLM (sonnet, sem tools) e gravadas pelo `brain wiki gravar`, que **valida** antes: link para nota inexistente, slug inválido ou página sem citação → página rejeitada, não consertada. Compilação parcial não carimba o hash nem apaga temas antigos. Nunca editadas à mão; o git do vault guarda o histórico | as notas continuam a fonte da verdade e o wiki é derivado; o job roda sozinho, então só o código pode garantir que nada inventado entra no vault | passar cada regeração pela revisão (a fila cresceria sem parar); deixar o LLM ler os arquivos com tools |
| **Wiki na busca** | **canal separado**: o `search_notes` devolve o top-k só com notas e anexa à parte a página de wiki mais próxima, se o cosseno passar de 0,5 (`WIKI_MIN_COSINE`) | medido: competindo no mesmo ranking, a página concentra os termos do tema e tira a nota do 1º lugar nas perguntas pontuais; nenhum desconto (`WIKI_PENALTY` de 0,03 a 0,15) separou os dois casos. No canal à parte, 4/4 perguntas de visão geral trazem a página certa, sem regressão nas pontuais | competir no ranking (−5 p.p. no Recall@1 das pontuais); uma tool `read_wiki` própria (depende de o modelo lembrar de chamar) |
| **Importação de conversas** | export oficial → `raw/` (não indexada) → triagem com haiku → **proposta**, nunca nota direta. Cada item precisa citar um trecho literal da conversa, conferido no código; projeto numa lista fechada (+ `pessoal`); no máximo 5 itens por conversa. A proposta não mexe no cursor da revisão de log (`avancarCursor: false`) | conversa com LLM tem muita sugestão que você não adotou e muita explicação genérica; o trecho obrigatório é o que impede o modelo de inventar uma decisão plausível, e a fila de revisão deixa a palavra final com você | extrair direto para nota (encheria o vault de ruído); pedir ao modelo para "despejar o que sabe" (sem evidência nem data); triagem com LLM local (mais lenta e pior na extração) |
| **Quem revisa a fila de propostas** | o **agente revisor** (sonnet, sem tools), às 08:45 e 20:45 (`brain-revisao-agente`), não o Heitor. Ele recebe as propostas de um projeto, os títulos das notas existentes e o texto da nota parecida, e devolve `aprovar`/`descartar` com motivo; o `brain revisar decidir` só aceita ids que estavam no contexto e exige o motivo, que fica em `.brain/revisao-agente.log`. Na dúvida, descarta: a fonte bruta (log ou `raw/`) continua guardada. Decidido em 2026-12-22 | o Heitor não quer revisar nada à mão: a fila acumulou 140 propostas; um revisor com outro modelo e outro prompt não aprova o próprio texto por inércia e pega duplicatas entre propostas | aprovar tudo direto (a fila tinha pares que diziam a mesma coisa); continuar com `[x]` manual. As dicas de Reels seguem outra fila e continuam pedindo ok humano |
| **Jobs sem agente** | só código, sem chamar modelo | painel, resumo e hoje não precisam de um; gastar uma sessão neles seria desperdício | pedir ao agente que rode o comando |
| **Sincronização com o iPhone** | Dropbox grátis + plugin Remotely Save no iPhone + `rclone bisync` no notebook (único uso do systemd) | custo zero e confiável; o `.git/` e o `.brain/` ficam fora da sincronização | iCloud via rclone (sem cliente oficial no Linux e o token expira em 30 dias, quebraria calado); Git no celular (instável, push pago); Syncthing (sem app oficial para iOS); Obsidian Sync (pago) |
| **Captura do celular** | um Atalho do iPhone acrescenta uma linha a `caixa.md`; o motor classifica depois | não precisa abrir o Obsidian; como a caixa só recebe linhas acrescentadas, quase não há conflito de sincronização | digitar no Obsidian do celular; o bloco de notas |
| **E-mail** | todo job deixa o aviso numa **fila**; só o `resumo` envia, às 12h e 19h, e só se houver ação | garante o teto de 2 por dia (anti-objetivo: e-mail demais) | cada job enviar o seu |
| **Datas** | vão para o Google Calendar (sem duplicar evento); ações, para o e-mail | são os canais que você já olha, e a agenda aparece na barra do sistema | criar um canal novo |
| **Ritual semanal** | ancorado no dia da reunião do projeto: rascunho do roadmap depois da reunião, cutucada se não houve commit no meio do ciclo, resumo na véspera | o hábito que funcionava morreu por falta de gatilho. O rascunho vai para o vault; publicar no site da IC continua sendo um pedido seu | roadmap só quando você pede; publicar o rascunho sozinho |
| **O que é "esfriando"** | projeto ativo cuja última atividade (commit do repo ou log do vault, o que for mais recente) passou do `ritmo` | vem do git, então não depende de você anotar nada | marcar à mão |
| **Falhas** | cada job grava o resultado em `.brain/saude.json`; o painel mostra; sem o Ollama a busca cai para o plano B lexical | o `bge-m3` já sumiu uma vez e ninguém percebeu | falhar calado; falhar com erro |
| **Concorrência** | trava entre processos por nome (`mkdir` atômico) em volta do painel, dos commits e de cada projeto | dois jobs ao mesmo tempo chegaram a apagar um ao outro e a colidir no `index.lock` do git | confiar que nunca coincidem |
| **Hooks que nunca travam** | `session-end` devolve o controle na hora e faz o trabalho pesado num processo destacado; a leitura do stdin tem tempo limite; `BRAIN_HOOKS_DISABLED` corta a recursão | um hook lento ou que dispara outra sessão atrapalharia todo o uso do Claude Code | resumir dentro do hook; deixar a recursão acontecer |
| **Instalar** | `install.sh` **simula por padrão**; só altera com `--aplicar`; faz backup de todo arquivo que mudar; é idempotente; `desinstalar.sh` desfaz | mexe em configuração real (`~/.claude/settings.json`, systemd, Orca), então o erro precisa ser barato de ver e de desfazer | instalador que aplica direto; um passo a passo para copiar e colar |
| **Hooks do Claude Code** | **mescla** no `settings.json`: preserva as entradas existentes de todos os eventos, acrescenta só se o comando ainda não está lá, valida o JSON e grava de forma atômica | o arquivo já tem hooks do Orca, e perdê-los quebraria outra ferramenta calado | sobrescrever o arquivo; editar com `sed` |
| **O que o instalador não faz** | não instala programas e não apaga nada seu. O que falta vira aviso com o comando para você rodar | instalar `pacman`, Ollama e rclone é decisão da máquina, não do repositório | instalar tudo sozinho |
| **Testar o instalador** | num HOME temporário (`--home`) com `orca`, `rclone`, `ollama`, `claude` e `systemctl` **falsos** no PATH | prova que a simulação não altera nada e que rodar duas vezes não duplica, sem encostar na máquina real | testar no HOME de verdade |
| **Privacidade** | as notas pessoais ficam no Dropbox sem criptografia na primeira versão; o `claude -p` envia trechos à Anthropic, como o Claude Code já faz; embeddings e busca seguem locais | criptografar exigiria o notebook descriptografar também. O `projeto.md` aceita `sincronizar: false` para casos futuros | criptografia desde o início |

### Quando trocar de armazenamento

O JSON não é para sempre. Os sinais de que chegou a hora:

| Sintoma | O que fazer |
|---|---|
| Carregar o índice passa de ~2s por pergunta | SQLite com extensão vetorial |
| Um único projeto passa de ~10 mil trechos | idem |
| Construir uma interface web de verdade | Postgres + pgvector |

Como o índice é derivado das notas, migrar é: apagar `data/`, reescrever `store.ts`,
reindexar. **Nada se perde.**

### A decisão realmente cara

Trocar o **modelo de embedding** invalida o índice inteiro — vetores de modelos
diferentes não são comparáveis. Por isso o arquivo grava qual modelo o gerou e descarta
o cache quando não bate. Foi testado cedo, com 15 trechos e 4 segundos de reindexação,
em vez de depois de dois anos de notas.

---

## 6. Qualidade: como medimos

`npm run eval` é **uma prova com gabarito**: 39 perguntas com a nota certa anotada ao
lado, mais 6 perguntas de controle sobre assuntos que não existem no acervo.

### O que cada número quer dizer

Exemplo real. Pergunta: *"onde os vetores ficam guardados?"* — resposta certa em
`decisao-armazenamento.md`:

```
1º lugar → arquitetura.md             (0,640)
2º lugar → decisao-armazenamento.md   (0,577)  ← a certa
3º lugar → decisao-armazenamento.md   (0,569)
```

| Métrica | A pergunta que ela faz | Neste exemplo |
|---|---|---|
| **Recall@1** | a certa veio em 1º? | ❌ veio em 2º |
| **Recall@3** | a certa está entre as 3 primeiras? | ✅ |
| **Recall@5** | a certa está entre as 5 primeiras? | ✅ |
| **MRR** | quão bem colocada? `1 ÷ posição` | 0,50 |

**Recall@5 é a métrica que decide se a ferramenta funciona.** O servidor entrega os **5
melhores trechos** ao Claude — só esses. Se a nota certa está entre eles, dá para
responder; se ficou em 6º, ela nunca chega, e a resposta sai errada ou não sai.

### Números de hoje

| Métrica | Valor |
|---|---|
| Recall@1 | 69% |
| Recall@3 | 92% |
| **Recall@5** | **97%** — 38 de 39 |
| MRR | 0,799 |
| Decisões revistas sinalizadas | 1/1 |
| Canal do wiki (desde 2026-12-21) | 4/4 perguntas de visão geral com a página certa; 0 controles negativos com página anexada |

> ⚠️ Estes números **oscilam em ±1 pergunta** a cada edição deste arquivo. O vault
> `dev-second-brain` indexa a pasta `docs/`, então escrever aqui muda o próprio acervo
> que está sendo medido. Não persiga a última casa decimal.

A única falha é *"quantas personas o projeto definiu?"* — pergunta de **contagem**, que
exige somar coisas espalhadas. Busca por trecho não faz isso. Limite conhecido, não bug.

### O acervo compete consigo mesmo

Em 2026-08-14, gravar quatro notas legítimas derrubou o Recall@1 de 72% para 69% e o MRR
de 0,816 para 0,797, **sem nenhuma linha da busca ter mudado**.

Medido tirando e recolocando as notas: **uma única pergunta se mexeu** — *"quem escreve a
resposta final para o usuário?"*, que caiu do 1º para o 4º lugar. Os três trechos que
passaram na frente vieram todos da nota nova sobre captura, com **0% de palavras em
comum** com a pergunta. É puramente semântico: o modelo entende "quem faz o quê entre o
Claude e o Heitor" como o mesmo assunto de "quem escreve a resposta".

**Isso não tem conserto, e não deveria ter.** É inerente a buscar por significado: quanto
mais o acervo cresce, mais vizinhos plausíveis cada pergunta tem. A defesa é o
**Recall@5**, que segurou em 97% — a resposta certa continua chegando ao Claude.

> **Como ler isto no futuro:** uma queda no Recall@1 depois de gravar notas é
> **esperada**, não regressão. Só investigue de verdade se o **Recall@5** cair.

### ⚠️ A limitação que você precisa conhecer

**A pontuação ordena, mas não julga.** Ela diz "o trecho A é mais parecido que o B".
Ela **não** diz "o trecho A é relevante".

Prova: uma pergunta sobre **tinta de parede** — assunto inexistente no acervo — pontua
**0,332**. Uma resposta legítima pontua **0,377**. Quase colados. Não existe um valor
acima do qual é bom; cortar em 0,35 mataria acertos verdadeiros junto com o lixo.

E isso **piora quanto maior o acervo**: mais texto, mais chance de coincidência.

```
vault pequeno (15 trechos) ........ lixo até 0,304
vault grande (1.543) .............. lixo até 0,380
todos os vaults juntos ............ lixo até 0,404
```

**Por isso quem julga relevância é o Claude, lendo o conteúdo, e não um número.** A
descrição da ferramenta o instrui a dizer "não encontrei registro" em vez de responder
por coincidência de palavras, e a saída avisa quando nem o melhor resultado é forte.

### 🚨 Regra permanente ao escrever perguntas de teste

**Nunca cite o texto das perguntas de controle nesta documentação.** O vault
`dev-second-brain` indexa a pasta `docs/`, então citá-las faz o assunto **passar a
existir** no acervo — e o controle deixa de ser controle.

Isso já aconteceu: durante três medições a qualidade parecia estar piorando, e a causa
era essa contaminação, introduzida por mim ao documentar o problema. Com controles
limpos, a suposta piora sumiu.

---

## 7. Experimentos que não deram certo

Registrados porque saber o que **não** funciona vale tanto quanto saber o que funciona —
e evita alguém tentar de novo daqui a seis meses.

| Experimento | Hipótese | Resultado medido | Status |
|---|---|---|---|
| **Busca lexical (BM25)** | palavra exata cobriria o ponto cego da busca por significado (nomes técnicos, siglas) | Recall@5 caiu de 97% para 94%. E as perguntas por termo exato (`bge-m3`, `GOMS`) **já acertavam sem ela** | desligada, `LEXICAL_WEIGHT=0` |
| **Expansão por grafo** | seguir os links `[[...]]` entre notas traria contexto que o vetor não tem | três mecanismos testados, nenhum melhorou. Só serve para trazer notas de **fora** do top-5, e o vault com links tem 15 trechos — tudo relevante já cabe lá | desligada, `GRAPH_BOOST=0` |
| **Cobertura lexical como filtro** | se nenhuma palavra da pergunta aparece, é sinal de que não há resposta | falhou: um acerto legítimo teve 17% de cobertura, porque "login de terceiros" e "sessão própria" não compartilham palavras — que é **exatamente o motivo de existir busca semântica** | descartada |
| **Penalidade para decisão revista** | a nota antiga competiria com a nova | a ordenação natural já resolve (0,683 contra 0,662). Qualquer penalidade piorava o resultado | `SUPERSEDED_PENALTY=0` |

O código dos dois primeiros continua no repositório, desligado e com o comando para
religar e medir. Não são ideias ruins — são técnicas reais que **não servem a este
acervo, neste tamanho**.

> **A lição:** antes da prova existir, as três primeiras teriam sido entregues como
> "melhorias", com argumento convincente e nenhum número. A diferença entre *"isso
> costuma funcionar"* e *"isso funciona aqui"* só aparece medindo.

---

## 8. Glossário

Todo termo técnico usado neste documento e nas nossas conversas.

| Termo | O que é, sem jargão |
|---|---|
| **RAG** | A técnica geral: em vez de dar todas as notas ao modelo, primeiro **recupera** os trechos relevantes e só então **gera** a resposta |
| **Chunk / trecho** | Um pedaço de nota, geralmente uma seção. A busca trabalha com trechos, não com arquivos inteiros |
| **Embedding / vetor** | Uma lista de 1024 números que representa o **significado** de um texto. Textos parecidos geram números parecidos |
| **Similaridade de cosseno** | A conta que mede o quanto dois vetores apontam para a mesma direção. Perto de 1 = mesmo assunto |
| **Índice** | O arquivo com todos os trechos e seus vetores. Derivado das notas, sempre reconstruível |
| **Vault** | A memória isolada de um projeto: quais pastas o alimentam e onde ficam suas anotações |
| **Ollama** | Programa que roda modelos de IA na sua máquina. Aqui, só para transformar texto em vetor |
| **MCP** | O protocolo que permite ao Claude Code usar programas externos como ferramentas. É como o segundo cérebro chega até você |
| **Front-matter** | O bloquinho no topo da nota com data, status e tags |
| **Recall@5** | Porcentagem de perguntas em que a nota certa aparece entre as 5 primeiras |
| **MRR** | Nota média que premia posição: 1º lugar vale 1,0; 2º vale 0,5; 3º vale 0,33 |
| **Separação** | A distância entre o pior acerto e o melhor falso positivo. Negativa = os dois se misturam |
| **Controle negativo** | Pergunta sobre assunto que não existe no acervo, usada para testar se a busca sabe dizer "não sei" |
| **Vault central** | A pasta `~/second-brain`, aberta no Obsidian: um lugar só com uma subpasta por projeto, o painel e a caixa. Tem git local, sem remote |
| **`estado.md`** | O resumo vivo de um projeto em ~30 linhas: onde parei, próximo passo, o que está em aberto. É o que você lê no painel e o que o agente recebe ao abrir a sessão |
| **Hook** | Um comando que o Claude Code roda sozinho em certos momentos (abrir ou fechar uma sessão). É assim que o registro acontece sem você pedir |
| **Job agendado** | Um timer do systemd que chama `scripts/jobs.sh rodar <job>`. Confere se há novidade antes de acordar o agente |
| **Precheck** | O teste rápido que roda antes do agente: se não há novidade, o agente nem acorda e não gasta cota |
| **Caixa** | O `caixa.md`: onde as pendências caem cruas, vindas do celular, antes de serem classificadas |
| **Ritual** | O ciclo semanal de um projeto com reunião: rascunho do roadmap, cutucada no meio e resumo na véspera |
| **Indexação incremental** | Reprocessar só o que mudou, comparando uma impressão digital (hash) de cada trecho |

---

## Onde mais procurar

| Assunto | Arquivo |
|---|---|
| Como instalar e usar no dia a dia | `README.md` |
| Por que o centro de trabalho é assim | `docs/superpowers/specs/2026-12-02-centro-de-trabalho-design.md` |
| Ligar o celular (Dropbox, Remotely Save, Atalho) | `docs/guias/celular.md` |
| O que o instalador faz e como desfazer | `scripts/install.sh` · `scripts/desinstalar.sh` |
| Decisões do MVP com o histórico completo | `docs/mvp.md` |
| As perguntas da prova de qualidade | `eval/questions.json` |
| Quais pastas alimentam cada projeto | `vaults.json` |
