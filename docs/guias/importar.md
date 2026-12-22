# Guia: importar conversas do ChatGPT e do Claude

O que você já decidiu conversando com o ChatGPT ou com o Claude fica preso lá. Este fluxo traz essas decisões para o segundo cérebro **sem encher o vault de ruído** e sem trabalho seu: dois agentes peneiram (um propõe, outro revisa) e só o que passa nos dois vira nota.

```
export (.zip)  →  raw/ (bruto, fora da busca)  →  triagem (haiku)  →  revisor (sonnet)  →  nota
```

## Antes da primeira importação: tirar `raw/` do Dropbox

O vault sincroniza com o Dropbox pelo `rclone bisync`. As conversas brutas são pessoais e não devem subir. O filtro do repo já exclui `raw/**`; falta copiar para a configuração instalada e refazer a base do bisync (o bisync recusa rodar quando o filtro muda):

```bash
cp scripts/install/rclone-filtros.txt ~/.config/second-brain/rclone-filtros.txt
systemctl --user stop rclone-sync.timer
source ~/.config/second-brain/rclone.env   # traz o BRAIN_RCLONE_REMOTE
rclone bisync ~/second-brain "$BRAIN_RCLONE_REMOTE" \
    --filters-file ~/.config/second-brain/rclone-filtros.txt --resync   # uma vez só
systemctl --user start rclone-sync.timer
```

## 1. Baixar o export

- **ChatGPT:** Settings → Data controls → Export data. Chega um link por e-mail com um `.zip`.
- **Claude:** Settings → Privacy → Export data. Também chega por e-mail.
- **Dump de memória:** peça a qualquer assistente "me diga tudo o que você sabe sobre mim" e salve a resposta num `.txt`.

Deixe o arquivo fora do repositório (ex.: `~/Downloads`). Ele nunca é extraído: o `brain` lê só o `conversations.json` de dentro do ZIP.

## 2. Importar (não chama LLM)

```bash
bin/brain importar arquivo ~/Downloads/chatgpt-export.zip
bin/brain importar arquivo ~/Downloads/memoria.txt          # dump de memória
bin/brain importar status
```

A origem é detectada pelo formato (`--origem chatgpt|claude|memoria` força). Conversas curtas (menos de 2 mensagens ou de 300 caracteres seus) ficam em `raw/`, mas marcadas como descartadas: não gastam triagem. Reimportar o mesmo export não duplica; conversa que continuou no site volta para a fila.

## 3. Triagem

```bash
scripts/importar-headless.sh --seco --max 3   # mostra o que o modelo extrairia, sem gravar
scripts/importar-headless.sh --max 10         # de verdade: cria as propostas
```

Cada conversa é uma chamada ao haiku (~20 s). Um export com centenas de conversas é processado em rodadas: rode de novo até `brain importar status` mostrar 0 pendentes. O log fica em `~/.local/state/second-brain/agentes.log`.

## 4. Revisão (automática)

Você não revisa nada. As propostas entram em `revisao-pendente.md`, cada uma com o rodapé dizendo de qual conversa veio, e o **agente revisor** (sonnet, sem tools) decide às 08:45 e às 20:45: aprova o que é decisão ou aprendizado de verdade e descarta duplicata, trivialidade, explicação genérica e dado sensível. Cada decisão fica com o motivo em `.brain/revisao-agente.log`. O que é sobre você, e não sobre um projeto, vai para o projeto `pessoal`.

A triagem também é automática: a automação `brain-importar` roda às 20:15 e tria até 10 conversas por dia. Depois de importar um export, não precisa fazer mais nada.

## O que a triagem garante

- **Evidência:** cada item cita uma frase literal da conversa, e o código confere que ela existe. Decisão inventada não tem de onde citar e é rejeitada.
- **Lista fechada:** o projeto precisa existir (ou ser `pessoal`).
- **Conservadora:** sugestão que você não adotou, explicação genérica e dado sensível ficam de fora; no máximo 5 itens por conversa.
- **Injeção:** o texto da conversa vai como dado não confiável, com os delimitadores neutralizados.
