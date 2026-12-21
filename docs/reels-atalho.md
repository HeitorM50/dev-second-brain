# Guia: Atalho "Mandar pro Brain" (Reels do Instagram)

Este guia ensina a criar no iPhone um Atalho chamado **Mandar pro Brain**. Ele aparece na folha de compartilhamento do Instagram e salva o link de um Reel direto no seu repositório privado `HeitorM50/brain-inbox`.

O fluxo completo funciona assim:

1. Você compartilha um Reel no Instagram usando o Atalho **Mandar pro Brain**.
2. O Atalho envia o link (e um comentário opcional) para a API do GitHub e cria um arquivo novo na pasta `reels/` do `brain-inbox`.
3. No notebook, o motor `brain` faz `git pull` do `brain-inbox` e importa o item automaticamente.

### Por que o `brain-inbox` funciona com um arquivo por item?

O `brain-inbox` é uma caixa de entrada remota: fontes externas (como o celular) **só criam arquivos novos**, nunca editam os antigos. Assim o motor no notebook só precisa puxar novidades (`git pull --ff-only`), sem risco de conflito de edição.

Cada Reel vira um arquivo em `reels/AAAA-MM-DD-HHMM-reel.md` (no horário local de Brasília), neste formato:

```markdown
---
url: https://www.instagram.com/reel/EXEMPLO/
---
Comentário opcional digitado na hora
```

Os três hífens (`---`) marcam o *frontmatter* YAML: é o cabeçalho estruturado onde o motor lê o link (`url:`) separado do seu comentário livre abaixo.

---

## 1. Criar o token de acesso no GitHub

Para o iPhone conseguir criar arquivos num repositório privado sem você fazer login toda vez, vamos gerar um **Fine-grained Personal Access Token** (token de acesso pessoal de permissão granular).

> **Por que *fine-grained* e não *classic*?** Pelo princípio do **menor privilégio**. Um token *classic* com permissão `repo` dá acesso total de leitura e escrita a **todos** os seus repositórios privados. O token *fine-grained* fica trancado em **um único repositório** (`brain-inbox`) e em **uma única permissão**. Se ele vazar, nenhum outro projeto seu fica exposto.

1. Acesse o GitHub no navegador, clique na sua foto (canto superior direito) e abra **Settings**.
2. No menu lateral esquerdo, role até o final e clique em **Developer settings**.
3. Clique em **Personal access tokens** → **Fine-grained tokens**.
4. Clique em **Generate new token**.
5. Preencha os campos:
   - **Token name:** `iphone-reels-brain-inbox` (um nome que deixe claro em qual aparelho ele está).
   - **Expiration:** escolha **Custom** e defina **1 ano** a partir de hoje (1 ano equilibra praticidade e segurança; se quiser, crie um lembrete para renovar antes de vencer).
   - **Repository access:** marque **Only select repositories** e selecione apenas **`HeitorM50/brain-inbox`**.
6. Abra a seção **Repository permissions**:
   - Encontre **Contents** e mude para **Read and write**.
   - **Não marque mais nada.** *(O GitHub marca automaticamente **Metadata: Read-only** porque é obrigatório para a API funcionar — pode deixar assim.)*
7. Role até o fim e clique em **Generate token**.
8. **Copie o token imediatamente.** Por segurança, o GitHub só mostra o valor completo uma única vez.

### Onde guardar o token no Atalho

Você vai colar esse token diretamente no cabeçalho `Authorization` do Atalho no Passo 3 (ou numa ação **Texto** no topo do Atalho, para ficar ainda mais fácil de trocar quando vencer em 1 ano). O Atalho fica salvo só na sua conta do iCloud/iPhone — nunca compartilhe o link do Atalho com o token dentro.

---

## 2. Testar o token no notebook com `curl` (antes de montar o Atalho)

Antes de montar tudo na tela pequena do iPhone, vale testar o token no terminal do notebook. Se esse comando funcionar, você já tem certeza de que o token e a permissão estão certos.

1. No terminal, guarde o token numa variável de ambiente sem deixá-lo visível na tela nem gravado no histórico de comandos:

   ```bash
   printf "Cole o token do GitHub: "; read -rs GITHUB_TOKEN; echo
   ```

   *(O que você colar não aparece na tela — isso é esperado. Aperte `Enter` depois de colar.)*

2. Rode o teste equivalente ao que o Atalho vai fazer:

   ```bash
   DATA=$(date +%Y-%m-%d-%H%M)
   CONTEUDO=$(printf -- "---\nurl: teste-do-terminal (o motor ignora: não é URL de Reel)\n---\nTeste pelo terminal\n" | base64 -w 0)

   curl -i -X PUT \
     "https://api.github.com/repos/HeitorM50/brain-inbox/contents/reels/${DATA}-reel.md" \
     -H "Authorization: Bearer ${GITHUB_TOKEN}" \
     -H "Accept: application/vnd.github+json" \
     -H "X-GitHub-Api-Version: 2022-11-28" \
     -H "Content-Type: application/json" \
     -d "{\"message\":\"inbox: reel\",\"content\":\"${CONTEUDO}\"}"

   unset GITHUB_TOKEN
   ```

   > **Por que cada detalhe importa aqui?**
   > - Nunca coloque o token direto no comando (`Bearer seu_token_aqui`): usar `$GITHUB_TOKEN` evita gravar a chave no histórico do terminal.
   > - `base64 -w 0` codifica o arquivo sem quebras de linha (no macOS, troque por `base64 | tr -d '\n'`).
   > - `unset GITHUB_TOKEN` apaga o token da memória do terminal ao terminar.

3. **Como saber se deu certo:** a primeira linha da resposta deve mostrar **`HTTP/2 201`** (ou `201 Created`) e um JSON confirmando o arquivo `reels/<data>-reel.md`. Você pode abrir o `brain-inbox` no GitHub para ver o arquivo criado (e apagá-lo depois, se não quiser importar esse teste).

Se der erro `401`, `403` ou `422`, consulte a seção **Problemas comuns** antes de ir para o iPhone.

---

## 3. Montar o Atalho no iPhone (ação por ação)

1. Abra o app **Atalhos** (*Shortcuts*) no iPhone.
2. Toque em **`+`** no canto superior direito para criar um novo atalho.
3. Toque no nome no topo e renomeie exatamente para **`Mandar pro Brain`**.
4. Antes de adicionar as ações, ative a folha de compartilhamento:
   - Toque no ícone de informações **`ⓘ`** na barra inferior.
   - Ative **Mostrar na Folha de Compartilhamento** (*Show in Share Sheet*).
   - Toque em **OK**.
5. Vai aparecer uma barra no topo do editor: *"Receber Qualquer entrada da Folha de Compartilhamento"*.
   - Toque em **Qualquer**, toque em **Limpar** e marque apenas **URLs** e **Texto**.
   - *(Por quê? Às vezes o Instagram compartilha o link como URL pura e às vezes como texto com legenda + link. Aceitar os dois garante que o Atalho sempre apareça.)*
   - Em *"Se não houver entrada"*, toque em **Continuar** e mude para **Parar e Responder**, com a mensagem `Compartilhe um Reel do Instagram para usar este atalho.` (evita criar arquivo vazio se você tocar no Atalho por engano).

Agora adicione as 7 ações abaixo, **nesta ordem**:

### Ação 1 — Obter URLs da Entrada (*Get URLs from Input*)

- Procure por **Obter URLs da Entrada** e adicione.
- Confirme que ela recebe **Entrada do Atalho** (*Shortcut Input*).
- **Por quê:** mesmo que o Instagram envie texto junto com o link, esta ação extrai só a URL do Reel.

### Ação 2 (opcional) — Pedir Entrada (*Ask for Input*)

- Procure por **Pedir Entrada** e adicione.
- Configure:
  - Tipo: **Texto**
  - Pergunta: `Alguma nota sobre esse Reel? (opcional)`
- **Por quê:** permite escrever em 3 segundos *por que* você salvou o vídeo (ex.: *"referência de edição"*, *"testar no projeto"*). Se não quiser comentar nada, é só tocar em **OK** com o campo vazio.

### Ação 3 — Formatar Data (*Format Date*)

- Procure por **Formatar Data** e adicione.
- Toque em **Data** e escolha **Data Atual** (*Current Date*) — o iPhone usa automaticamente o horário local de Brasília.
- Toque na setinha **`>`** para abrir as opções:
  - Formato de Data: **Personalizado** (*Custom*)
  - String de Formato: `yyyy-MM-dd-HHmm`
- **Por quê:** esse formato vira o nome do arquivo (`AAAA-MM-DD-HHMM-reel.md`). Atenção às maiúsculas e minúsculas: **`MM`** maiúsculo é mês, **`HH`** maiúsculo é hora em 24h e **`mm`** minúsculo é minuto.

### Ação 4 — Montar o texto do arquivo (*Text*)

- Procure por **Texto** e adicione.
- Escreva o conteúdo abaixo dentro da caixa:

```markdown
---
url: [URLs]
---
[Entrada Fornecida]
```

- **Atenção às variáveis azuis:** não digite `[URLs]` nem `[Entrada Fornecida]` com o teclado. Toque na barra de sugestões acima do teclado (ou em **Selecionar Variável**) e escolha a variável azul **URLs** (saída da Ação 1) e **Entrada Fornecida** (saída da Ação 2).
- *(Se você pulou a Ação 2 opcional, deixe apenas as três primeiras linhas terminando em `---`.)*

### Ação 5 — Codificação Base64 (*Base64 Encode*)

- Procure por **Codificação Base64** e adicione.
- Confirme:
  - Modo: **Codificar** (*Encode*)
  - Entrada: **Texto** (saída da Ação 4)
- **Passo obrigatório:** toque na setinha **`>`** para abrir as opções e mude **Quebras de Linha** (*Line Breaks*) para **Nenhuma** (*None*).
- **Por quê:** a API do GitHub exige que o conteúdo do arquivo seja enviado em Base64 (uma codificação que transforma acentos e quebras de linha em caracteres seguros dentro de um JSON). O padrão do iOS insere quebras de linha a cada 76 caracteres, o que quebra o envio para o GitHub — por isso mudar para **Nenhuma** é obrigatório.

### Ação 6 — Obter Conteúdo do URL (*Get Contents of URL*)

- Procure por **Obter Conteúdo do URL** e adicione.
- **Por quê usar "Obter" para enviar?** No app Atalhos, essa é a ação única para fazer qualquer chamada HTTP na internet (ler ou gravar).
- No campo **URL**, digite:

```text
https://api.github.com/repos/HeitorM50/brain-inbox/contents/reels/[Data Formatada]-reel.md
```

  *(Substitua `[Data Formatada]` escolhendo a variável azul **Data Formatada** da Ação 3.)*

- Toque na setinha **`>`** para abrir as opções da requisição e configure:
  - **Método:** `PUT` *(na API do GitHub, `PUT` nesse endereço cria um arquivo novo).*
  - **Cabeçalhos** (*Headers*) — toque em **Adicionar novo cabeçalho** 3 vezes:
    1. Chave: `Authorization` · Valor: `Bearer SEU_TOKEN_AQUI` *(mantenha o espaço depois de `Bearer`; troque `SEU_TOKEN_AQUI` pelo token copiado no Passo 1)*
    2. Chave: `Accept` · Valor: `application/vnd.github+json` *(pede a resposta no formato oficial da API)*
    3. Chave: `X-GitHub-Api-Version` · Valor: `2022-11-28` *(fixa a versão da API para evitar surpresas em atualizações futuras)*
  - **Corpo da Solicitação** (*Request Body*): escolha **JSON** e toque em **Adicionar novo campo** 2 vezes (ambos do tipo **Texto**):
    1. Chave: `message` · Texto: `inbox: reel` *(mensagem do commit criado no repositório)*
    2. Chave: `content` · Texto: escolha a variável azul **Codificado em Base64** (saída da Ação 5)

  *(Dica: se preferir facilitar a troca do token quando vencer em 1 ano, crie uma ação **Texto** no começo do Atalho só com o token e coloque `Bearer [Texto]` no cabeçalho `Authorization`.)*

### Ação 7 — Mostrar Notificação (*Show Notification*)

- Procure por **Mostrar Notificação** e adicione.
- Configure o texto para: `Reel salvo no brain-inbox!`
- *(Opcional)* Abra a setinha **`>`** e coloque o **Título** como `Mandar pro Brain`.
- **Por quê:** como o envio roda em segundo plano, a notificação avisa que o Atalho terminou.

Toque em **OK** para salvar o Atalho.

---

## 4. Como usar o Atalho no Instagram

A opção **Mostrar na Folha de Compartilhamento** já foi ligada no Passo 3 (se quiser conferir, toque em `ⓘ` dentro do Atalho).

No Instagram, há um detalhe que confunde na primeira vez: **o botão de compartilhar abre primeiro a lista de DMs do próprio Instagram**, e não o menu do iPhone. Para chegar no Atalho:

1. Abra qualquer Reel no Instagram.
2. Toque no ícone de **Compartilhar** (o aviãozinho de papel).
3. Na fileira de ícones na parte de baixo da tela de DMs, deslize para o lado e toque em **Compartilhar via…** (*Share to…*) ou **Mais…** (o ícone de compartilhar do sistema do iOS).
4. Agora abre a folha de compartilhamento do iPhone. Role a lista para baixo e toque em **Mandar pro Brain**.
5. *(Na primeira vez, o iOS pode pedir permissão para o Atalho acessar `api.github.com` — toque em **Sempre Permitir**.)*
6. Digite um comentário (ou toque em **OK** direto) e aguarde a notificação de sucesso.

> **Dica para ficar mais rápido:** na folha de compartilhamento do iOS, role até o fim, toque em **Editar Ações…** e toque no **`+`** verde ao lado de **Mandar pro Brain**. Ele sobe para os **Favoritos** e aparece logo no topo da lista.

---

## 5. Problemas comuns

| Erro ou sintoma | Causa provável | Como resolver |
|---|---|---|
| **401 Unauthorized** | Token errado, vencido, revogado ou falta da palavra `Bearer ` antes do token | Confira o cabeçalho `Authorization`: precisa ser exatamente `Bearer ` + espaço + token. Se o token venceu ou foi revogado, gere outro no Passo 1. |
| **403 Forbidden** | O token existe, mas não tem permissão para escrever no `brain-inbox` | No GitHub, confira se o token tem acesso ao repo `HeitorM50/brain-inbox` e se a permissão **Contents** está como **Read and write** (e não *Read-only*). |
| **422 Unprocessable Entity** | Já existe um arquivo com o mesmo nome (acontece ao mandar 2 Reels no mesmo minuto) | Na Ação 3 (**Formatar Data**), mude o formato para `yyyy-MM-dd-HHmm-ss` (com hífen antes dos segundos). Isso gera nomes únicos por segundo e continua compatível com o padrão de leitura do motor. |
| **Erro de JSON inválido ou 400/422 mesmo com nome novo** | Base64 foi gerado com quebras de linha | Na Ação 5 (**Codificação Base64**), toque em `>` e confirme que **Quebras de Linha** está em **Nenhuma** (*None*). |
| **A URL do Reel vem com `?igsh=...` no final** | Parâmetro de rastreamento que o Instagram adiciona ao compartilhar | **Não precisa fazer nada.** Pode salvar do jeito que veio — o motor `brain` limpa esses parâmetros automaticamente ao importar. |
| **O arquivo chega com `[URLs]` escrito literalmente** | O texto foi digitado na mão em vez de ligar a variável azul | Na Ação 4 (**Texto**), apague `[URLs]` e selecione a variável azul **URLs** na barra acima do teclado. |
| **O Atalho não aparece ao tocar no aviãozinho do Instagram** | O aviãozinho mostra primeiro a tela de DMs do Instagram | Toque em **Compartilhar via…** / **Mais…** na barra inferior da tela de DMs para abrir a folha de compartilhamento do iOS. |

---

## 6. Segurança

- **Raio de ação limitado:** o token *fine-grained* só consegue ler e criar arquivos em `HeitorM50/brain-inbox`. Ele não acessa seus outros repositórios, nem o vault completo, nem configurações da sua conta.
- **Se perder ou tiver o iPhone roubado:**
  1. Entre no GitHub em outro computador ou celular.
  2. Vá em **Settings → Developer settings → Personal access tokens → Fine-grained tokens**.
  3. Encontre `iphone-reels-brain-inbox` e clique em **Delete**.
  4. O acesso do celular é cortado na hora.
- **Não compartilhe o Atalho com o token dentro:** se algum dia quiser exportar o Atalho, remova o token do cabeçalho `Authorization` antes.

---

## 7. Texto proposto para o README do `brain-inbox`

Copie e cole o bloco abaixo no `README.md` do repositório `HeitorM50/brain-inbox` (no mesmo padrão das regras da pasta `duet/`):

````markdown
### `reels/`

Reels do Instagram salvos pelo iPhone através do Atalho **Mandar pro Brain** (via API REST do GitHub). O motor `brain` no notebook puxa os arquivos novos com `git pull --ff-only` e importa para o segundo cérebro.

Regras desta pasta:

- **Um Reel por arquivo**, nomeado `reels/AAAA-MM-DD-HHMM-reel.md` no horário local de Brasília (ou `reels/AAAA-MM-DD-HHMM-SS-reel.md` se houver mais de um no mesmo minuto).
- **Nunca editar nem apagar arquivos existentes:** o Atalho só cria arquivos novos para evitar conflitos de git.
- **Um commit por item**, sempre com a mensagem `inbox: reel`.
- **Formato do arquivo:** frontmatter YAML com o link em `url:` e comentário opcional no corpo (parâmetros como `?igsh=` podem ficar; o motor limpa):

```markdown
---
url: https://www.instagram.com/reel/...
---
Comentário opcional digitado na hora
```
````
