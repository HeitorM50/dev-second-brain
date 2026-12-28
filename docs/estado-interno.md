# Estado interno: os JSON de `.brain/`

O motor guarda o que precisa lembrar entre uma execução e outra em arquivos JSON dentro de
`<vault>/.brain/`. Este documento diz quem grava cada um, o que acontece se um deles quebrar e como
consertar. O código está em `src/vault/estado-interno.ts` (regras de cada arquivo) e
`src/vault/json-interno.ts` (ler, recuperar e gravar).

## O que aconteceu em 26/12

Às 21:04:58, dois fins de sessão gravaram `estado-hash.json` ao mesmo tempo. O código da época abria
o arquivo final e escrevia direto nele, sem trava. O texto longo (373 bytes) entrou primeiro; o curto
(371) entrou por cima e não cobriu os 2 bytes finais. Sobrou uma `}` no fim, e o JSON ficou inválido.

O erro ficou escondido porque a leitura fazia `catch { return {} }`: arquivo quebrado parecia arquivo
vazio. Havia um risco maior: quem lê "vazio" e grava em seguida **apaga o resto do arquivo**.

Três mudanças cuidam disso:

1. **Gravação:** sempre num temporário seguido de `rename`, com a trava do arquivo. Quem lê vê a
   versão antiga ou a nova, nunca a metade.
2. **Leitura:** "não existe" e "está quebrado" são respostas diferentes. Quebrado vira um aviso na
   Saúde, no componente `estado-interno`.
3. **Reparo:** `brain saude reparar`.

A prova com processos reais está em `tests/apoio/corrida-estado.ts`.

## O que cada arquivo faz quando está inválido

- **parar:** o comando falha antes de qualquer efeito. Repetir evento, e-mail ou chamada de modelo é
  pior que atrasar.
- **pular:** lê vazio, não grava e segue. O arquivo quebrado fica intacto para o reparo.
- **recomeçar:** guarda uma cópia do quebrado e refaz o conteúdo.
- **cache:** recomeça sem cópia, porque o conteúdo vem todo de outro lugar.
- **avisar:** quem lê segue como se o arquivo não existisse.

| Arquivo | Quem grava | Trava | Se estiver inválido | Antes desta mudança |
|---|---|---|---|---|
| `estado-hash.json` | `estado.ts`: fim de sessão, `brain estado` | `estado-registros` | pular | lia vazio; a gravação seguinte apagava os outros projetos |
| `estado-carimbo.json` | `estado.ts`: os mesmos | `estado-registros` | pular | igual |
| `estado-visto.json` | `estado-log.ts`: `brain estado contexto` e `gravar` | `estado-visto` (nova) | recomeçar | **mesmo defeito:** gravação direta, sem trava comum |
| `progresso-visto.json` | `roadmap-progresso.ts`: `brain progresso contexto` e `gravar` | `ritual` | recomeçar | **mesmo defeito:** `contexto` gravava direto e sem trava |
| `progresso.json` | `roadmap-progresso.ts` | `ritual` | recomeçar | gravação direta: uma queda no meio truncava |
| `eventos-criados.json` | `agenda-concluidas.ts`: `brain caixa aplicar`, `brain hoje` | `caixa` | pular; `caixa aplicar` para | gravação direta: uma queda no meio truncava |
| `caixa.json` | `caixa.ts`: `brain caixa aplicar` | `caixa` | parar | itens antigos entravam de novo nas pendências |
| `eventos.json` | `caixa.ts` | `caixa` | parar | perdia a ligação com a agenda |
| `envios.json` | `fila.ts`: `brain resumo --enviar` | `fila-email` | parar ao enviar; o preview segue | o teto diário voltava a zero |
| `ritual.json` | `ritual.ts` | `ritual` | parar | avisos do ciclo saíam repetidos |
| `revisao.json` | `revisao.ts`: `brain revisar` | `revisao` | parar | o log inteiro voltava para o modelo |
| `propostas/<id>.json` | `revisao.ts` | `revisao` | a linha fica na fila, com erro | a proposta aprovada sumia sem virar nota |
| `sugestoes-pendencia.json` | `sugestoes.ts` | `sugestoes` | pular | a gravação seguinte apagava os outros projetos |
| `saude.json` | `health.ts`: todos | `saude` | recomeçar, aproveitando o que se salva | zerava calado |
| `agenda-cache.json` | `agenda.ts` | `agenda-cache` | cache | igual, sem aviso |
| `foco.json` | `foco.ts` | nenhuma (`rename`) | cache | igual, sem aviso |
| `reels.json` | `reels.ts` | `reels` | parar | já parava |
| `reels-decisoes.json` | `reels-cards.ts` | `reels-propostas` | parar | já parava |
| `import/<origem>.json` | `importar/raw.ts` | `importar` | parar | já parava |
| `config.json` | só `scripts/install.sh` | nenhuma (`mv`) | avisar; `resumo --enviar` para | a caixa do celular desligava calada |
| `fila-email/<id>.json` | `fila.ts` | nenhuma ao criar (`rename`, nome único); `fila-email` ao enviar | avisar | o item era ignorado calado |

Fora da tabela: `leituras.jsonl` só acrescenta linhas e já ignora linha ruim. Os
`hook-session-*.json` duram segundos, e o hook já recupera os que sobram.

## Como consertar

```bash
brain saude reparar                                 # só mostra
brain saude reparar estado-hash.json --confirmar    # conserta um arquivo
```

Sem `--confirmar`, nada muda. O comando mostra nomes de chaves e nunca valores, porque há e-mail e
texto pessoal nesses arquivos.

Com `--confirmar`, ele pega a trava de quem grava o arquivo e relê. Se já estiver válido, desiste. Se
não, guarda o original em `.brain/corrompidos/`, confere a cópia e só então conserta.

O que conta como salvo:

- **Sobra depois do fim:** o JSON completo do começo. Só a sobra é descartada.
- **Cortado no meio:** as entradas de primeiro nível seguidas de vírgula. A última sai mesmo que
  pareça inteira, porque `12` pode ser o começo de `123`.
- **Nada aproveitável:** o arquivo recomeça vazio. Em `propostas/` e `fila-email/`, onde metade de um
  item não serve, o arquivo sai da pasta.

Em `caixa.json`, `ritual.json` e `agenda-cache.json` tudo fica dentro de uma única chave. Cortados no
meio, eles não têm nada que se salve com certeza: prefira a cópia do backup diário no Dropbox.

## Arquivo novo em `.brain/`

Registre em `ARQUIVOS` (`estado-interno.ts`) a trava, a política e o que se perde. Use `lerInterno` e
`gravarInterno`, sempre com a trava na mão.
