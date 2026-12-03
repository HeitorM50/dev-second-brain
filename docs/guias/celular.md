# Guia: configurar o iPhone e a sincronização com o vault

Este guia configura, a **custo zero**, o fluxo completo entre o seu iPhone e o seu notebook:

1. Você fala ou digita uma pendência no Atalho do iPhone (**"Anotar pendência"**).
2. A linha entra em `caixa.md` e sincroniza pelo **Dropbox**.
3. No notebook, o `rclone` puxa a mudança a cada 5 minutos.
4. O motor `brain` classifica a pendência, coloca em `pendencias.md`, cria o evento no **Google Calendar** (se tiver data) e atualiza a seção **Hoje** do painel `Início.md`.

> **Resumo do que é gratuito aqui:** conta Dropbox Basic (2 GB), plugin **Remotely Save** no Obsidian do iPhone, `rclone` no Linux e app **Atalhos** da Apple.

---

## 1. Criar a conta no Dropbox

1. Acesse [dropbox.com](https://www.dropbox.com) e crie uma conta gratuita (**Dropbox Basic — 2 GB**).
   - Se a tela insistir num plano pago/teste grátis, clique na opção menor de continuar com o plano básico gratuito.
2. Instale o app **Dropbox** no iPhone (App Store) e faça login com essa conta.
3. No iPhone, abra o app nativo **Arquivos** → aba **Explorar** → toque nos três pontinhos (`...`) no topo → **Editar** → ative a chave do **Dropbox** → toque em **OK**.
   - Isso permite que o iPhone enxergue as pastas do Dropbox dentro do app Arquivos (vamos testar isso no Passo 4).

---

## 2. Instalar o Obsidian e o Remotely Save no iPhone

> **Por que fazer o celular antes do primeiro `rclone`?** Porque ao conectar o Remotely Save ao Dropbox, o próprio Dropbox cria automaticamente a pasta de aplicativo `Apps/remotely-save/` com o nome exato que o plugin espera.

1. Instale o **Obsidian** no iPhone (App Store).
2. Ao abrir, escolha **Criar novo cofre** (Create new vault):
   - Nome do cofre: **`second-brain`** (use exatamente esse nome para bater com o padrão do `rclone`).
   - Armazenamento: **No meu iPhone** (não precisa marcar iCloud).
3. Dentro do Obsidian, abra **Configurações** (engrenagem) → **Plugins da comunidade** → **Ativar plugins da comunidade**.
4. Clique em **Explorar**, procure por **Remotely Save**, clique em **Instalar** e depois em **Ativar**.
5. Abra as configurações do **Remotely Save**:
   - **Escolher um serviço remoto (Choose A Remote Service):** selecione **Dropbox**.
   - Clique em **Autenticar (Auth)** → autorize no navegador do Dropbox → volte ao Obsidian.
   - Em **Pasta base remota (Remote Base Directory)**, deixe vazio (o padrão usa o nome do cofre: `second-brain`).
   - *(Opcional, recomendado)* Ative **Sincronizar ao abrir (Sync on Start)** e **Sincronização automática a cada X minutos** (por exemplo, 5 ou 10 minutos).
6. Toque no ícone de sincronização do Remotely Save (duas setas) na barra lateral para fazer a primeira sincronização vazia e criar a pasta no Dropbox.

### Qual é a pasta exata criada no Dropbox?

O Remotely Save usa o modo *App Folder* do Dropbox (uma pasta restrita ao plugin). **O nome da pasta raiz depende do idioma da conta Dropbox no momento em que ela foi criada**, e é o nome real, não só uma tradução visual:

- Conta em português: `dropbox:Aplicativos/remotely-save/second-brain`
- Conta em inglês: `dropbox:Apps/remotely-save/second-brain`

Para descobrir qual é o seu, rode `rclone lsd dropbox:` depois do Passo 3.2. Se aparecer `Aplicativos`, crie o `rclone.env` do Passo 3.3, porque a unidade do systemd usa `Apps` por padrão.

Se você der outro nome ao cofre no iPhone (por exemplo, `meu-vault`), troque o último trecho do caminho.

---

## 3. Configurar o `rclone` no notebook (Arch / Omarchy)

### 3.1 Instalar o `rclone`

```bash
sudo pacman -S rclone
```

### 3.2 Conectar ao Dropbox com `rclone config`

Rode:

```bash
rclone config
```

Siga as respostas no terminal:

1. `n` (New remote)
2. **name:** `dropbox`
3. **Storage:** digite `dropbox` (ou o número correspondente ao Dropbox na lista)
4. **client_id:** aperte `Enter` (deixe vazio)
5. **client_secret:** aperte `Enter` (deixe vazio)
6. **Edit advanced config?** `n`
7. **Use web browser to automatically authenticate?** `y`
   - O navegador vai abrir na página do Dropbox; faça login e clique em **Permitir**.
8. **Keep this "dropbox" remote?** `y`
9. `q` para sair.

Confirme que o `rclone` enxerga a pasta do Remotely Save:

```bash
rclone lsd dropbox:
rclone lsf -R --max-depth 3 dropbox:Aplicativos   # ou dropbox:Apps, conforme o comando acima
```

Você deve ver `second-brain` listado.

### 3.3 Copiar os arquivos de sincronização e fazer o primeiro `--resync`

A partir da raiz do repositório `dev-second-brain`:

```bash
mkdir -p ~/.config/second-brain ~/.config/systemd/user
cp scripts/install/rclone-filtros.txt ~/.config/second-brain/rclone-filtros.txt
cp scripts/install/rclone-sync.service ~/.config/systemd/user/rclone-sync.service
cp scripts/install/rclone-sync.timer ~/.config/systemd/user/rclone-sync.timer
```

Se você usou um nome diferente de `second-brain` para o cofre ou outro nome de remoto no `rclone`, crie `~/.config/second-brain/rclone.env`:

```bash
cat <<'EOF' > ~/.config/second-brain/rclone.env
BRAIN_RCLONE_REMOTE=dropbox:Apps/remotely-save/SEU-VAULT
EOF
```

Agora rode **uma única vez** o `bisync` com `--resync` para criar a base inicial (ele vai juntar o vault local `~/second-brain` com o Dropbox, ignorando `.git/`, `.brain/` e `.obsidian/workspace*`):

```bash
rclone bisync ~/second-brain dropbox:Aplicativos/remotely-save/second-brain \
  --filters-file ~/.config/second-brain/rclone-filtros.txt \
  --resync \
  --verbose
```

> Troque `Aplicativos` por `Apps` se a sua conta estiver em inglês.
>
> **Se o Atalho já gravou no Dropbox antes deste passo**, os dois lados terão um `caixa.md` diferente, e o `--resync` mantém só um deles. Antes de rodar, veja o remoto com `rclone cat dropbox:Aplicativos/remotely-save/second-brain/caixa.md` e copie as linhas para o `~/second-brain/caixa.md` local.

> Dica: se quiser ver o que seria copiado antes de rodar de verdade, adicione `--dry-run` no comando acima primeiro.

### 3.4 Ativar a sincronização automática a cada 5 minutos

```bash
systemctl --user daemon-reload
systemctl --user enable --now rclone-sync.timer
```

Confira se o timer está ativo:

```bash
systemctl --user list-timers rclone-sync.timer
```

Como o timer tem `Persistent=true`, se o notebook estiver desligado ou suspenso, ele sincroniza assim que você ligar de novo.

---

## 4. Criar o Atalho "Anotar pendência" no iPhone

O Atalho serve para "cuspir" uma pendência em 5 segundos — digitando ou ditando — sem precisar abrir o Obsidian.

1. Abra o app **Atalhos** (Shortcuts) no iPhone.
2. Toque em **`+`** no canto superior direito para criar um novo atalho.
3. Toque no nome no topo e renomeie exatamente para **`Anotar pendência`** (esse será o comando da Siri).
4. Adicione as 4 ações abaixo, nesta ordem:

### Ação 1 — Perguntar o texto (ou ditado)

- Procure por **Pedir Entrada** (*Ask for Input*).
- Configure:
  - Tipo: **Texto**
  - Pergunta: `Qual é a pendência?`
- *(Na hora de usar, você pode digitar ou tocar no ícone de microfone do teclado — ou simplesmente falar pela Siri.)*

### Ação 2 — Formatar a data e hora atuais

- Procure por **Formatar Data** (*Format Date*).
- Toque em **Data** → escolha **Data Atual** (*Current Date*).
- Toque na setinha (`>`) para abrir opções:
  - Formato de Data: **Personalizado** (*Custom*)
  - String de Formato: `yyyy-MM-dd HH:mm`

### Ação 3 — Montar a linha no padrão da caixa

- Procure por **Texto** (*Text*).
- Dentro da caixa de texto, escreva:

```text
- [Data Formatada] · [Entrada Fornecida]
```

*(Onde `[Data Formatada]` é a variável da Ação 2 e `[Entrada Fornecida]` é a variável da Ação 1. O separador `·` é o ponto médio, mas o motor também aceita `-` ou `|` se preferir.)*

> O motor também aceita a linha sem o `- ` inicial e com `•` no lugar de `·`. Se a primeira linha gravada for literalmente `[Data Formatada] • [Entrada Fornecida]`, as variáveis não foram ligadas: toque no campo e escolha a variável azul, em vez de digitar o nome.

Exemplo do que essa ação produz:

```text
- 2026-12-02 15:40 · entregar relatório da IC sexta
```

### Ação 4 — Acrescentar a linha em `caixa.md`

- Procure por **Anexar ao Arquivo de Texto** (*Append to Text File*).
- Ligue a entrada dela ao **Texto** da Ação 3.
- Em **Caminho do Arquivo**, digite: `caixa.md`
- Deixe marcada a opção **Criar Nova Linha** (*Make New Line*).
- Agora toque no campo da pasta (normalmente aparece `Atalhos` ou `iCloud Drive`) para escolher o destino:
  - Tente selecionar **`Dropbox > Aplicativos > remotely-save > second-brain`**.

### Atenção sobre Dropbox no app Atalhos (e alternativa garantida)

Em versões mais antigas do iOS, a ação *Anexar ao Arquivo de Texto* tinha um seletor direto "Serviço: Dropbox". Nas versões recentes do iOS, a Apple passou a usar a integração do app **Arquivos** para nuvens de terceiros — e, dependendo da versão do iOS e do app Dropbox, o Dropbox pode aparecer desabilitado ou dar o erro *"O arquivo não existe"* ao tentar anexar em segundo plano.

> **O que não foi possível confirmar na criação deste guia:** sem testar num iPhone físico com a sua versão exata do iOS e do app Dropbox, não é possível garantir se a ação *Anexar ao Arquivo de Texto* aceita gravar direto em `Dropbox > Aplicativos > remotely-save > second-brain` sem erro de permissão.

**Se der erro ou o Dropbox não aparecer como opção na Ação 4, use esta alternativa (100% nativa e confiável):**

1. Na Ação 4 (**Anexar ao Arquivo de Texto**), escolha a pasta local do Obsidian no próprio iPhone:
   **`No Meu iPhone > Obsidian > second-brain`**
2. Em **Caminho do Arquivo**, mantenha `caixa.md`.
3. O Atalho passa a gravar instantaneamente direto no seu cofre local do Obsidian (sem erro de nuvem e funciona até sem internet).
4. Assim que você abrir o Obsidian (ou na sincronização automática do Remotely Save), o `caixa.md` sobe para o Dropbox e chega no notebook.

---

## 5. Colocar o atalho na tela inicial e na Siri

### Na Siri

Como o atalho se chama **Anotar pendência**, a Siri já reconhece o nome automaticamente:

- Diga: **"E aí Siri, anotar pendência"** (ou segure o botão lateral).
- A Siri pergunta: *"Qual é a pendência?"*
- Fale normalmente, por exemplo: *"Revisar relatório da IC até sexta às 14 horas"*.

### Na tela inicial (ou Botão de Ação / Tela Bloqueada)

- **Tela inicial:** dentro do app Atalhos, toque nos três pontinhos (`...`) do atalho → ícone de compartilhar → **Adicionar à Tela de Início** → escolha um ícone e cor → **Adicionar**.
- **Widget na Tela Bloqueada:** pressione a Tela Bloqueada → **Personalizar** → adicione o widget **Atalhos** → selecione **Anotar pendência**.
- **Botão de Ação (iPhone 15 Pro ou mais novo):** *Ajustes → Botão de Ação → Atalho → Anotar pendência*.

---

## 6. Como testar de ponta a ponta

1. **Dispare o Atalho no iPhone** com uma frase de teste, por exemplo:
   `Testar pendência do celular amanhã às 10h`
   - Se estiver usando a alternativa da pasta local do Obsidian, abra o Obsidian e toque em sincronizar no Remotely Save.
2. **Puxe a mudança no notebook** (sem esperar os 5 minutos):

   ```bash
   systemctl --user start rclone-sync.service
   ```

3. **Confira se a linha chegou em `~/second-brain/caixa.md`:**

   ```bash
   tail -n 5 ~/second-brain/caixa.md
   ```

4. **Teste a detecção pelo motor `brain`:**

   ```bash
   ./bin/brain caixa tem-novidade && echo "Tem novidade!"
   ./bin/brain caixa pendentes --json
   ```

5. **Aguarde a automação `brain-caixa`** (roda a cada 30 min entre 7h e 23h no Orca) ou rode uma vez pela interface do Orca:
   - Confira `~/second-brain/pendencias.md` (o item aparece na seção do projeto ou em `## Pessoal`).
   - Confira o **Google Calendar** (o evento de amanhã às 10h deve aparecer).
   - Rode `./bin/brain hoje` e abra `~/second-brain/Início.md` para ver a seção **Hoje** preenchida.

---

## 7. O que fazer se algo falhar

| Sintoma | Causa provável | Como resolver |
|---|---|---|
| A linha do iPhone não chega no notebook | Timer do `rclone` parado ou erro de rede/token | Rode `systemctl --user status rclone-sync.service` e `journalctl --user -u rclone-sync.service -n 30`. Se o token do Dropbox expirou, rode `rclone config reconnect dropbox:`. |
| `rclone bisync` reclama de estado inconsistente / pede resync | Os filtros foram alterados ou houve muitos arquivos apagados de uma vez | Rode novamente o comando `rclone bisync ... --resync` do Passo 3.3 (com `--dry-run` antes para conferir). |
| Atalho dá erro *"O arquivo não existe"* no Dropbox | Restrição do app Arquivos do iOS com o Dropbox | Troque a pasta da Ação 4 para `No Meu iPhone > Obsidian > second-brain` (alternativa do Passo 4) e confirme que `caixa.md` já existe lá dentro. |
| A pendência entrou em `pendencias.md`, mas não foi para o Google Calendar | Orca fechado ou conta Google desconectada no Orca | Abra o Orca, confira a conexão do Google Calendar e teste `orca calendar list`. Veja também a seção **Saúde** em `Início.md` — falhas da caixa e do `hoje` aparecem lá. |
| A seção **Hoje** diz *"Agenda indisponível"* | Orca fechado ou Google desconectado na hora em que `brain hoje` rodou | Reconecte o Google no Orca e rode `./bin/brain hoje` novamente. As pendências de `pendencias.md` continuam aparecendo normalmente mesmo sem agenda. |
| Uma pendência foi para `## Pessoal` em vez do projeto | O nome/slug não bateu com nenhum projeto registrado | Confira os projetos com `./bin/brain projetos` e mova a linha manualmente em `pendencias.md` se quiser. |
