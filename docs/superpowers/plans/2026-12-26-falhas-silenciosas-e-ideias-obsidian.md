# Falhas silenciosas e ideias do Obsidian: plano de implementação

> **Para agentes:** SUB-SKILL OBRIGATÓRIA: superpowers:executing-plans (ou superpowers:subagent-driven-development), tarefa por tarefa. Os passos usam checkbox (`- [ ]`).

**Objetivo:** fazer toda falha de agente aparecer no painel, tirar três projetos do "recém-registrado", corrigir a duplicata e a data em UTC, e impedir que decisão velha continue parecendo atual.

**Arquitetura:** nenhuma peça nova de infraestrutura. As tarefas 1 a 4 consertam o que existe (`scripts/*-headless.sh`, `automations.sh`, `src/notes.ts`). A 5 é um arquivo `.base` no vault. A 6 troca a ideia do `brain lint` semanal por uma checagem no momento em que a nota nasce.

**Stack:** TypeScript/Node (ESM), `node:test`, bash, Orca, Obsidian Bases.

**Origem:** check-up de 2026-12-26 (não há spec separado; as evidências estão em cada tarefa).

## Restrições globais

- `src/embed.ts` tem mudança não commitada de outra sessão: **nunca** entra num commit deste plano. Usar `git add <arquivos>`, nunca `-A`.
- Commit, push e mudança no Orca só com ok do Heitor. Commits em português, sem menção ao Claude.
- Nenhum fluxo termina em "o Heitor aprova".
- Agente agendado continua sem ferramentas (`--tools ""`); quem grava é o `brain`.
- Teste nunca toca o vault real: `BRAIN_HOME` temporário e `claude`/`orca` falsos.
- Uma tarefa por vez, com explicação e pausa entre elas.

## Atenção na revisão

1. O `claude` falha e escreve o erro no **stdout**: a mensagem precisa chegar à Saúde (tarefa 1).
2. Dois projetos na mesma rodada, o primeiro falha e o segundo passa: a Saúde fica vermelha (tarefa 1).
3. `estado.md` escrito à mão e sem carimbo: nunca é sobrescrito (tarefa 2).
4. O Orca não responde durante a instalação: abortar, não criar tudo de novo (tarefa 3).
5. A decisão nova corrige só **parte** da antiga: a antiga continua ativa (tarefa 6).

---

### Tarefa 1: a Saúde enxerga todos os agentes

**Evidência:** em 25/12, às 20:01 e 20:03, `revisao` falhou e o painel ficou verde. O log diz só "claude falhou", porque a resposta com o motivo é jogada fora.

**Arquivos:** criar `src/brain/commands/saude.ts`, `scripts/saude.sh` e `tests/saude-agentes.test.ts`; alterar `scripts/agente-headless.sh`, `scripts/caixa-headless.sh`, `scripts/importar-headless.sh`.

**Produz:** `brain saude registrar <componente> <ok|falha> [detalhe]`, que chama `recordHealth`. Componentes: `agente-revisao`, `agente-revisor`, `agente-roadmap`, `agente-sugestoes`, `agente-wiki`, `agente-caixa`, `agente-importar`.

- [x] Escrever os testes, rodando os scripts com um `claude` falso no PATH:
  - `claude` sai com 1 e imprime `Limite atingido` no stdout → `saude.json` tem `agente-revisao.ok === false` e o detalhe contém o slug e `Limite atingido`;
  - dois slugs, falha e sucesso → `ok === false`;
  - rodada toda certa depois de uma falha → `ok === true`;
  - `--seco` → `saude.json` não muda;
  - `caixa-headless.sh` com `claude` falho → `agente-caixa.ok === false`;
  - `brain saude registrar x talvez` → código 2.
- [x] Rodar `node --import tsx --test tests/saude-agentes.test.ts` e ver falhar.
- [x] Criar o comando. Nos scripts: guardar os últimos 300 caracteres da resposta (sem linhas `mise`) na falha, registrar uma vez no fim e, se houve falha, rodar `brain painel` para o aviso não esperar até as 07:00. No `caixa-headless.sh`, que usa `set -e`, registrar por `trap ... EXIT`.
- [x] Rodar o teste novo e a suíte: tudo passa.
- [ ] Commit (com ok): `fix(saude): falha de agente agendado aparece no painel`.

### Tarefa 2: o `estado.md` acompanha o log dos workers

**Evidência:** `party-people-lab`, `party-people-espelho` e `fireworks-buildathon` têm log e continuam no texto inicial. `brain log` grava o log, mas só o hook `session-end` reescreve o estado.

**Escolha:** um job diário que lê o log novo. Alternativa descartada: chamar o modelo a cada `brain log`, que gastaria uma chamada por worker (foram 5 num dia só).

**Arquivos:** alterar `src/vault/estado.ts`, `src/brain/commands/hook.ts`, `src/brain/commands/estado.ts`, `scripts/agente-headless.sh`; criar `src/vault/estado-log.ts`, `scripts/automations.d/estado.sh`, `tests/estado-log.test.ts`.

**Produz:**
- movidas de `hook.ts` para `vault/estado.ts`, sem mudar o comportamento: `lerCarimbos(): Record<string, string>`, `gravarCarimboEstado(slug: string, quando: Date): void`, `estadoPodeReceber(project: Project, estadoAtual: string, sessao: Date): boolean`;
- `projetosComEstadoAtrasado(max = 4): string[]`: não arquivados cuja última entrada de `lerEntradasLog(slug)` passa em `estadoPodeReceber`;
- `contextoEstado(slug: string): string`: estado atual mais as entradas depois do carimbo (no máximo as 15 últimas), com `neutralizarDelimitadoresNaoConfiaveis`;
- `gravarEstadoDoLog(slug: string, markdown: string): void`: exige os títulos `## Onde parei`, `## Próximo passo` e `## Em aberto`, grava, carimba com o horário da última entrada **enviada** e commita;
- subcomandos `brain estado precisa`, `brain estado contexto <slug>`, `brain estado gravar <slug>`; tarefa `estado` (haiku, md) no `agente-headless.sh`; automação `brain-estado` às `40 6 * * *`, antes do painel das 07:00.

- [ ] Escrever os testes:
  - estado inicial + log de worker → aparece em `projetosComEstadoAtrasado()`;
  - estado inicial sem log → não aparece;
  - estado escrito à mão, sem carimbo → não aparece;
  - carimbo mais novo que o log → não aparece;
  - markdown sem `## Próximo passo` → lança erro e o arquivo fica igual;
  - entrada de log criada entre `contexto` e `gravar` → o projeto continua atrasado.
- [ ] Ver falhar, implementar, ver passar junto com `tests/hooks-session.test.ts`.
- [ ] Conferir em modo seco: `scripts/agente-headless.sh estado --seco party-people-lab`. Mostrar o texto ao Heitor.
- [ ] Com ok: rodar para os três projetos e registrar a automação.
- [ ] Commit (com ok): `feat(estado): log dos workers atualiza o estado do projeto`.

### Tarefa 3: uma só `brain-revisao-propor`

**Evidência:** há duas, `bc451f31…` (02/12, com o prompt antigo que manda esperar a aprovação do Heitor) e `84a7f4e2…` (21/12). Causa provável: `carregar_existentes` trata erro do Orca como "nenhuma automação existe" e o instalador cria de novo.

**Arquivos:** alterar `scripts/automations.sh` e `tests/ritual-ciclo.test.ts`.

- [ ] Teste: `orca` falso em que `automations list` sai com 1 → o script sai com código diferente de 0 e nenhum `create` é chamado.
- [ ] Ver falhar; fazer `carregar_existentes` abortar com mensagem quando o comando falha. Saída vazia com código 0 continua valendo como lista vazia.
- [ ] Suíte passa.
- [ ] Com ok: `orca-ide automations remove` na `bc451f31-7e5a-4f3e-b5fd-0e2c8a7db52a` (apaga também o histórico dela) e conferir que sobra uma.
- [ ] Commit (com ok): `fix(automacoes): erro do Orca não duplica automação`.

### Tarefa 4: data da nota no fuso local

**Evidência:** `src/notes.ts:87` e `src/brain/commands/hook.ts:434` usam `toISOString()`, que é UTC. Às 21h de Brasília já é o dia seguinte.

**Arquivos:** criar `src/datas.ts` e `tests/datas.test.ts`; alterar `src/notes.ts`, `src/brain/commands/hook.ts`, `src/vault/log.ts`.

**Produz:** `dataLocal(date?: Date): string` (`AAAA-MM-DD`), movida de `formatDateYmd` em `log.ts`.

- [ ] Teste num processo com `TZ=America/Sao_Paulo`: `dataLocal(new Date("2026-12-27T00:30:00Z")) === "2026-12-26"`.
- [ ] Ver falhar, implementar, trocar os três usos, ver passar.
- [ ] Commit (com ok): `fix(notas): data gravada no fuso local`.

As notas antigas com data trocada ficam como estão.

### Tarefa 5: tabela de decisões (ideia do kepano)

**Por quê:** hoje só dá para ver decisões projeto a projeto. As 146 decisões e os 49 aprendizados já têm `data`, `projeto` e `status`, então a tabela sai pronta, sem mexer em nota.

**Arquivos:** criar `~/second-brain/decisoes.base`.

- [ ] Criar com a skill `obsidian:obsidian-bases`. Filtro: arquivos em `projetos/` cuja pasta termina em `/decisoes`. Colunas: nome, `projeto`, `data`, `status`. Visões: **Recentes** (data decrescente), **Por projeto** (agrupada), **Substituídas** (`status == "superseded"`) e **Reavaliar** (`revisar_em` preenchido e até hoje).
- [ ] Conferir no Obsidian: Recentes lista 146 e Substituídas lista 2 (ou os totais do dia).
- [ ] Commit no vault.

`revisar_em` é a ideia do `review:` do groepl: uma data opcional para repensar a decisão. Entra no `save_note` pela tarefa 6.

### Tarefa 6: decisão nova avisa qual antiga ela muda (no lugar do `brain lint`)

**Verificação feita:** dos 1.851 pares de decisões do mesmo projeto, foram lidos 61, começando pelos mais parecidos. Resultado: **1 contradição real** (legenda dos Reels: a nota de 21/12 diz 5 tentativas, a de 22/12 e o código dizem 4). Um segundo caso já conhecido, `bge-m3` → `bge-m3-q8`, só aparece na posição 79. Links quebrados: 0 em 388 notas.

**Conclusão:** uma varredura semanal gastaria cota para achar quase nada, e a semelhança não põe os casos reais no topo. O melhor momento é quando a nota nasce: o revisor já lê a nota parecida. Os dois casos são mudanças **parciais**, então marcar a antiga como `superseded` esconderia conteúdo ainda válido. Daí dois tipos de relação.

**Arquivos:** criar `src/vault/relacao.ts` e `tests/relacao.test.ts`; alterar `src/notes.ts`, `src/mcp-server.ts`, `src/vault/revisao.ts`, `src/vault/revisao-agente.ts`, `scripts/agente-headless.sh`.

**Produz:**
- `type Relacao = { nota: string; tipo: "substitui" | "atualiza" }`, com `nota` relativa à pasta do projeto;
- `aplicarRelacao(slug: string, relacao: Relacao, notaNova: string): string | null` (devolve o erro ou `null`):
  - `substitui`: a antiga ganha `status: superseded` e `superseded_by: <nome da nova>`;
  - `atualiza`: a antiga segue `ativo` e ganha, abaixo do título, `> Atualizada em parte por [[<caminho da nova>]] em <dataLocal()>.`;
- `saveNote(vault, config, title, content, opcoes?: { relacao?: Relacao; revisarEm?: string })`;
- `save_note` no MCP com `substitui?`, `atualiza?` (só um dos dois) e `revisar_em?` (`AAAA-MM-DD`);
- `DecisaoAgente` com `relacao?: Relacao`, aceita só se `acao` for `aprovar` e `nota` for a `parecidaCom` daquela proposta, a única que o revisor leu; `aplicarRevisao(acoes?, relacoes?: ReadonlyMap<string, Relacao>)`.

- [ ] Escrever os testes:
  - `substitui` → `isSuperseded` verdadeiro na antiga e corpo intacto;
  - `atualiza` → antiga continua `ativo`, com a linha de aviso uma única vez mesmo se aplicada duas vezes;
  - nota inexistente ou caminho com `../` → erro, e a nota nova é gravada mesmo assim;
  - revisor aponta nota diferente de `parecidaCom` → relação ignorada, aprovação mantida;
  - `substitui` e `atualiza` juntos → erro, nada gravado.
- [ ] Ver falhar, implementar, ver passar com `revisao-agente`, `revisao-fluxo` e `wiki`.
- [ ] Acrescentar ao prompt do `revisor` a regra: "substitui" só quando nada da antiga continua valendo; na dúvida, "atualiza".
- [ ] Aplicar `atualiza` nos dois casos conhecidos: `decisao-legenda-dos-reels-via-yt-dlp-so-de-metadados` e `decisao-modelo-embedding`.
- [ ] `npm run eval` antes e depois: Recall@5 não cai.
- [ ] Commit (com ok): `feat(notas): decisão nova marca a antiga que ela muda`.

## Fora do plano

- Queda da busca de 93% para 90%: `docs/arquitetura.md` já decidiu não ajustar com variação desse tamanho.
- Trocar os plugins Calendar e Iconize: antigos, mas funcionando.
- Instalar `obsidian-wiki` ou `claude-obsidian`: competiriam com o `brain`.
