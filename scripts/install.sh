#!/usr/bin/env bash
# Instalador do centro de trabalho (dev-second-brain).
#
# Liga tudo na máquina: comando `brain`, vault, hooks do Claude Code, sync com o celular,
# automações do Orca e instruções globais das outras CLIs.
#
# Princípios (o porquê de cada um está em docs/arquitetura.md, seção 5):
#   1. SIMULA por padrão. Só altera algo com --aplicar.
#   2. IDEMPOTENTE: rodar duas vezes dá o mesmo resultado, sem duplicar nada.
#   3. REVERSÍVEL: todo arquivo alterado ganha um backup `.bak-<data>`, e
#      scripts/desinstalar.sh desfaz o que este script pôs.
#   4. NÃO APAGA configuração alheia: acrescenta ao que já existe (hooks do Orca, por exemplo).
#   5. NÃO INSTALA programas: o que faltar vira [aviso] com o comando para você rodar.
#
# Cada passo imprime uma destas marcas:
#   [ok]              já está como deveria (ou foi feito agora, com --aplicar)
#   [faria]           mudaria algo, mas estamos simulando
#   [pulado: motivo]  não se aplica ou não dá para fazer agora
#   [aviso]           precisa de atenção sua (também aparece no resumo final)

set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd -- "$SCRIPT_DIR/.." && pwd)"

usage() {
  cat <<'EOF'
Uso: scripts/install.sh [--aplicar] [--email <endereço>] [--home <dir>]

Sem --aplicar, só SIMULA: mostra o que faria e não altera nada.

Opções:
  --aplicar          Aplica de verdade (com backup de todo arquivo alterado)
  --email <endereço> Grava o destinatário dos resumos em <vault>/.brain/config.json
  --home <dir>       Usa <dir> no lugar do seu HOME (para testes). Com isto, o systemd e o
                     Orca reais só são tocados se você definir BRAIN_SYSTEMCTL / ORCA_BIN.
  -h, --help         Mostra esta ajuda

Para desfazer: scripts/desinstalar.sh [--aplicar] [--home <dir>]
EOF
}

APLICAR=0
EMAIL=""
HOME_ARG=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --aplicar) APLICAR=1; shift ;;
    --email)
      [[ $# -ge 2 ]] || { echo "--email precisa de um endereço" >&2; exit 2; }
      EMAIL="$2"; shift 2 ;;
    --home)
      [[ $# -ge 2 ]] || { echo "--home precisa de um diretório" >&2; exit 2; }
      HOME_ARG="$2"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Argumento desconhecido: $1" >&2; usage >&2; exit 2 ;;
  esac
done

if [[ -n "$EMAIL" && ! "$EMAIL" =~ ^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$ ]]; then
  echo "E-mail inválido: \"$EMAIL\"" >&2
  exit 2
fi

# --- Ambiente ---------------------------------------------------------------------------
# Tudo que o instalador toca fica sob $HOME. Com --home, trocamos o HOME inteiro (inclusive
# para os programas que chamamos), então um teste nunca encosta na máquina real.
MODO_TESTE=0
if [[ -n "$HOME_ARG" ]]; then
  [[ -d "$HOME_ARG" ]] || { echo "--home: \"$HOME_ARG\" não é um diretório" >&2; exit 2; }
  HOME="$(cd -- "$HOME_ARG" && pwd)"
  export HOME
  BRAIN_HOME="$HOME/second-brain"   # com --home, o vault de teste nunca vem do ambiente real
  MODO_TESTE=1
else
  BRAIN_HOME="${BRAIN_HOME:-$HOME/second-brain}"
fi
export BRAIN_HOME

ORCA_DEFINIDO="${ORCA_BIN+definido}"
ORCA_BIN="${ORCA_BIN:-orca}"
SYSTEMCTL_DEFINIDO="${BRAIN_SYSTEMCTL+definido}"
SYSTEMCTL="${BRAIN_SYSTEMCTL:-systemctl}"
export ORCA_BIN

TSX="$REPO_DIR/node_modules/.bin/tsx"
AVISOS=()

# --- Saída ------------------------------------------------------------------------------
passo()  { printf '\n%s\n' "$*"; }
ok()     { printf '  [ok] %s\n' "$*"; }
faria()  { printf '  [faria] %s\n' "$*"; }
pulado() { printf '  [pulado: %s] %s\n' "$1" "$2"; }
aviso()  { printf '  [aviso] %s\n' "$*"; AVISOS+=("$*"); }

# Imprime a saída de um programa (já com marcas [ok]/[faria]/[aviso]) e guarda os avisos.
repassar_marcas() {
  local linha
  while IFS= read -r linha; do
    printf '  %s\n' "$linha"
    if [[ "$linha" == "[aviso]"* ]]; then
      AVISOS+=("${linha#\[aviso\] }")
    fi
  done <<<"$1"
}

# --- Registro de propriedade --------------------------------------------------------------
# <HOME>/.config/second-brain/instalacao.json guarda EXATAMENTE o que o instalador criou ou
# alterou (link, hooks, unidades com hash, automações, arquivos de instrução, backups). O
# desinstalador só remove o que está nele: o que já existia antes da instalação nunca entra.
# Este JS é o único código que lê e grava o registro (escrita atômica; só grava se mudou).
REGISTRO="$HOME/.config/second-brain/instalacao.json"
REG_JS="$(cat <<'JS'
const fs = require("node:fs"), path = require("node:path");
const [, arquivo, op, ...args] = process.argv;
let reg = null;
try { reg = JSON.parse(fs.readFileSync(arquivo, "utf8")); }
catch (e) { if (e.code !== "ENOENT") { console.error("registro inválido: " + e.message); process.exit(3); } }
const leitura = ["tsv", "vazio"].includes(op);
if (reg === null) reg = { versao: 1, repo: process.env.REG_REPO || "", criadoEm: new Date().toISOString() };
const antes = JSON.stringify(reg);
const pares = (lista) => {
  const o = {};
  for (const s of lista) {
    const t = s.replace(/^\+/, ""), i = t.indexOf("="), v = t.slice(i + 1);
    if (v !== "") o[t.slice(0, i)] = v === "true" ? true : v === "false" ? false : v;
  }
  return o;
};
const lista = (k) => (Array.isArray(reg[k]) ? reg[k] : (reg[k] = []));
let codigo = 0;
switch (op) {
  case "set": reg[args[0]] = pares(args.slice(1)); break;
  case "unset": delete reg[args[0]]; break;
  case "add": if (!lista(args[0]).includes(args[1])) reg[args[0]].push(args[1]); break;
  case "upsert": { // upsert <chave> <campo-id> k=v ... (+k=v: se já existe, mantém o valor antigo)
    const [chave, id, ...resto] = args, obj = pares(resto), manter = resto.filter((s) => s[0] === "+").map((s) => s.slice(1).split("=")[0]);
    const itens = lista(chave), pos = itens.findIndex((x) => x[id] === obj[id]);
    if (pos >= 0) for (const k of manter) if (k in itens[pos]) obj[k] = itens[pos][k];
    if (pos >= 0) itens[pos] = obj; else itens.push(obj);
    break;
  }
  case "del": { // del <chave> <campo-id|-> <valor>
    const [chave, id, valor] = args;
    if (Array.isArray(reg[chave])) reg[chave] = reg[chave].filter((x) => (id === "-" ? x : x[id]) !== valor);
    break;
  }
  case "tsv": { // tsv <chave> <campo> ...: uma linha por item (ou o texto, se for lista de textos)
    const [chave, ...campos] = args, v = reg[chave];
    const linha = (x) => (typeof x === "object" ? campos.map((c) => (x[c] === undefined ? "" : String(x[c]))).join("\t") : String(x));
    if (Array.isArray(v)) v.forEach((x) => console.log(linha(x)));
    else if (v !== undefined) console.log(linha(v));
    break;
  }
  case "vazio": { // ainda sobra algo do instalador no registro?
    const h = reg.hooks && Array.isArray(reg.hooks.entradas) ? reg.hooks.entradas.length : 0;
    const resta = reg.link || reg.timer || h > 0 || ["arquivos", "automacoes", "instrucoes"].some((k) => (reg[k] || []).length > 0);
    codigo = resta ? 1 : 0;
    break;
  }
  default: console.error("operação desconhecida: " + op); process.exit(2);
}
if (!leitura && JSON.stringify(reg) !== antes) {
  fs.mkdirSync(path.dirname(arquivo), { recursive: true });
  const tmp = arquivo + "." + process.pid + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(reg, null, 2) + "\n");
  fs.renameSync(tmp, arquivo);
}
process.exit(codigo);
JS
)"

# reg <op> ...: atualiza o registro (só com --aplicar; a simulação nunca grava nada).
reg() {
  (( APLICAR )) || return 0
  REG_REPO="$REPO_DIR" node -e "$REG_JS" "$REGISTRO" "$@" \
    || aviso "não consegui atualizar o registro $REGISTRO"
}

carimbo() { date +%Y%m%d-%H%M%S-%3N; }

# Copia $1 para $1.bak-<data>, anota o backup no registro e imprime o caminho do backup.
fazer_backup() {
  local alvo="$1" backup
  backup="$alvo.bak-$(carimbo)"
  cp -p -- "$alvo" "$backup"
  reg add backups "$backup"
  printf '%s' "$backup"
}

hash_de() { sha256sum -- "$1" | cut -d' ' -f1; }

# Grava o conteúdo do arquivo $1 em $2 de forma atômica (temporário na mesma pasta + mv),
# preservando permissões se $2 já existir. Segue symlink (dotfiles) em vez de trocá-lo.
gravar_atomico() {
  local origem="$1" destino="$2" tmp
  if [[ -L "$destino" ]]; then destino="$(readlink -f -- "$destino")"; fi
  mkdir -p -- "$(dirname -- "$destino")"
  tmp="$(dirname -- "$destino")/.$(basename -- "$destino").tmp.$$"
  if [[ -e "$destino" ]]; then cp -p -- "$destino" "$tmp"; fi
  cat -- "$origem" > "$tmp"
  mv -- "$tmp" "$destino"
}

printf 'dev-second-brain — instalador\n'
printf '  repositório: %s\n' "$REPO_DIR"
printf '  HOME:        %s\n' "$HOME"
printf '  vault:       %s\n' "$BRAIN_HOME"
if (( APLICAR )); then
  printf '  modo:        APLICAR (faz backup de tudo que alterar)\n'
else
  printf '  modo:        SIMULAÇÃO (nada será alterado; use --aplicar para valer)\n'
fi

# --- 1. Dependências --------------------------------------------------------------------
passo "1. Dependências (nada é instalado; o que faltar vira aviso)"

checar_comando() {
  local comando="$1" instalar="$2"
  if command -v "$comando" >/dev/null 2>&1; then
    ok "$comando encontrado"
  else
    aviso "$comando não encontrado. Para instalar: $instalar"
  fi
}

checar_comando node "sudo pacman -S nodejs npm"
checar_comando git "sudo pacman -S git"

if [[ -x "$TSX" ]]; then
  ok "dependências do npm instaladas"
else
  aviso "faltam as dependências do npm. Para instalar: (cd \"$REPO_DIR\" && npm install)"
fi

if command -v ollama >/dev/null 2>&1; then
  if modelos="$(ollama list 2>/dev/null)"; then
    if grep -q 'bge-m3' <<<"$modelos"; then
      ok "ollama com o modelo bge-m3"
    else
      aviso "o ollama não tem o modelo bge-m3 (sem ele a busca cai para o plano B lexical). Para instalar: ollama pull bge-m3"
    fi
  else
    aviso "o ollama não respondeu. Para ligar: sudo systemctl start ollama"
  fi
else
  aviso "ollama não encontrado. Para instalar: yay -S ollama (ou o pacote do seu gerenciador) e depois: ollama pull bge-m3"
fi

checar_comando rclone "sudo pacman -S rclone"

# Plano B dos Reels: sem isto, quando o Gemini falha a análise sai sem a fala.
if [[ -x "$HOME/.local/share/second-brain/whisper/bin/python" ]]; then
  ok "whisper local instalado"
else
  aviso "falta o whisper local (transcreve os Reels quando o Gemini falha). Para instalar: \"$REPO_DIR/scripts/instalar-whisper.sh\""
fi

ORCA_RESOLVIDO="$(command -v "$ORCA_BIN" 2>/dev/null || true)"
ORCA_UTIL=0
if [[ -z "$ORCA_RESOLVIDO" ]]; then
  aviso "orca não encontrado no PATH. Instale o Orca e registre o CLI (as automações dependem dele)."
elif [[ "$ORCA_RESOLVIDO" == "/usr/bin/orca" ]]; then
  # No Linux, /usr/bin/orca costuma ser o leitor de tela do GNOME, que NÃO é o Orca IDE.
  aviso "\"orca\" aponta para /usr/bin/orca, o leitor de tela do GNOME, e não para o Orca IDE. Rode com ORCA_BIN=orca-ide (ou o CLI do Orca IDE)."
else
  ok "orca encontrado ($ORCA_RESOLVIDO)"
  ORCA_UTIL=1
fi

# --- 2. Comando brain no PATH -----------------------------------------------------------
passo "2. Comando \`brain\` (link em ~/.local/bin)"
LINK_BRAIN="$HOME/.local/bin/brain"
ALVO_BRAIN="$REPO_DIR/bin/brain"

if [[ -L "$LINK_BRAIN" ]]; then
  atual="$(readlink -- "$LINK_BRAIN")"
  if [[ "$atual" == "$ALVO_BRAIN" ]]; then
    ok "$LINK_BRAIN já aponta para $ALVO_BRAIN"
  else
    aviso "$LINK_BRAIN já aponta para $atual; não mexi. Para trocar: ln -sfn \"$ALVO_BRAIN\" \"$LINK_BRAIN\""
  fi
elif [[ -e "$LINK_BRAIN" ]]; then
  aviso "$LINK_BRAIN já existe e não é um link; não mexi."
elif (( APLICAR )); then
  mkdir -p -- "$HOME/.local/bin"
  ln -s -- "$ALVO_BRAIN" "$LINK_BRAIN"
  reg set link "caminho=$LINK_BRAIN" "alvo=$ALVO_BRAIN"
  ok "link criado: $LINK_BRAIN -> $ALVO_BRAIN"
else
  faria "criar o link $LINK_BRAIN -> $ALVO_BRAIN"
fi

case ":$PATH:" in
  *":$HOME/.local/bin:"*) ;;
  *) aviso "~/.local/bin não está no seu PATH; acrescente ao shell: export PATH=\"\$HOME/.local/bin:\$PATH\"" ;;
esac

# --- 3. Vault e migração ----------------------------------------------------------------
passo "3. Vault central e migração das notas (os dois são idempotentes)"
if [[ ! -x "$TSX" ]]; then
  pulado "sem npm install" "não dá para rodar o brain init nem a migração"
elif (( APLICAR )); then
  if saida="$("$REPO_DIR/bin/brain" init 2>&1)"; then
    ok "brain init: ${saida}"
  else
    aviso "brain init falhou: $saida"
  fi
  if saida="$("$TSX" "$REPO_DIR/scripts/migrar.ts" --aplicar 2>&1)"; then
    ok "migração aplicada (projetos dev-second-brain e grupo03; notas já migradas são mantidas)"
  else
    aviso "a migração falhou: $saida"
  fi
else
  faria "rodar \`brain init\` (cria $BRAIN_HOME com git local) e \`npx tsx scripts/migrar.ts --aplicar\`"
fi

# --- 4. E-mail dos resumos --------------------------------------------------------------
passo "4. Destinatário dos resumos por e-mail"
CONFIG_BRAIN="$BRAIN_HOME/.brain/config.json"

# Lê o e-mail atual do config.json (vazio se não existir ou estiver inválido).
email_atual() {
  [[ -f "$CONFIG_BRAIN" ]] || return 0
  node -e '
    try {
      const c = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"));
      if (typeof c.email === "string") process.stdout.write(c.email);
    } catch {}
  ' "$CONFIG_BRAIN"
}

if [[ -n "$EMAIL" ]]; then
  if [[ "$(email_atual)" == "$EMAIL" ]]; then
    ok "e-mail já gravado em $CONFIG_BRAIN"
  elif (( APLICAR )); then
    mkdir -p -- "$(dirname -- "$CONFIG_BRAIN")"
    if [[ -f "$CONFIG_BRAIN" ]]; then
      backup="$(fazer_backup "$CONFIG_BRAIN")"
    else
      backup=""
    fi
    # Mescla com o que já houver no arquivo (outras chaves ficam) e grava de forma atômica.
    tmp="$CONFIG_BRAIN.tmp.$$"
    EMAIL_NOVO="$EMAIL" node -e '
      const fs = require("node:fs");
      let atual = {};
      try { atual = JSON.parse(fs.readFileSync(process.argv[1], "utf8")); } catch {}
      if (typeof atual !== "object" || atual === null || Array.isArray(atual)) atual = {};
      atual.email = process.env.EMAIL_NOVO;
      fs.writeFileSync(process.argv[2], JSON.stringify(atual, null, 2) + "\n");
    ' "$CONFIG_BRAIN" "$tmp"
    mv -- "$tmp" "$CONFIG_BRAIN"
    ok "e-mail gravado em $CONFIG_BRAIN${backup:+ (backup: $backup)}"
  else
    faria "gravar o e-mail em $CONFIG_BRAIN"
  fi
elif [[ -n "$(email_atual)" ]]; then
  ok "e-mail já configurado em $CONFIG_BRAIN"
else
  aviso "sem destinatário: o resumo por e-mail não vai enviar. Rode de novo com --email <seu endereço>."
fi

# --- 5. Hooks do Claude Code ------------------------------------------------------------
passo "5. Hooks do Claude Code (mescla no ~/.claude/settings.json, sem perder o que já existe)"
SETTINGS="$HOME/.claude/settings.json"
if [[ ! -x "$TSX" ]]; then
  pulado "sem npm install" "a mescla de hooks usa o tsx"
else
  args=(--settings "$SETTINGS" --modelo "$SCRIPT_DIR/install/claude-hooks.json" --repo "$REPO_DIR" --registro "$REGISTRO")
  (( APLICAR )) && args+=(--aplicar)
  saida="$("$TSX" "$SCRIPT_DIR/install/mesclar-hooks.ts" "${args[@]}" 2>&1)" || true
  repassar_marcas "$saida"
fi

# --- 6. Sincronização com o celular (systemd + rclone) ----------------------------------
passo "6. Sincronização do vault (rclone bisync via systemd de usuário)"
UNIT_DIR="$HOME/.config/systemd/user"
CFG_DIR="$HOME/.config/second-brain"

# instalar_arquivo <origem> <destino> <atualizar|manter>
#   atualizar: se já existe e difere, faz backup e substitui (arquivo é nosso)
#   manter:    se já existe e difere, deixa como está (pode ter sido editado por você)
instalar_arquivo() {
  local origem="$1" destino="$2" modo="$3" backup
  if [[ ! -e "$destino" ]]; then
    if (( APLICAR )); then
      mkdir -p -- "$(dirname -- "$destino")"
      cp -- "$origem" "$destino"
      reg upsert arquivos caminho "caminho=$destino" "sha256=$(hash_de "$destino")" "substituiu=false"
      ok "copiado: $destino"
    else
      faria "copiar para $destino"
    fi
  elif cmp -s -- "$origem" "$destino"; then
    ok "já está igual: $destino"
  elif [[ "$modo" == "manter" ]]; then
    ok "já existe e difere do modelo; mantido como está: $destino"
  elif (( APLICAR )); then
    backup="$(fazer_backup "$destino")"
    cp -- "$origem" "$destino"
    reg upsert arquivos caminho "caminho=$destino" "sha256=$(hash_de "$destino")" "substituiu=true" "backup=$backup"
    ok "atualizado: $destino (backup: $backup)"
  else
    faria "atualizar $destino (com backup)"
  fi
}

instalar_arquivo "$SCRIPT_DIR/install/rclone-filtros.txt" "$CFG_DIR/rclone-filtros.txt" manter
instalar_arquivo "$SCRIPT_DIR/install/rclone-sync.service" "$UNIT_DIR/rclone-sync.service" atualizar
instalar_arquivo "$SCRIPT_DIR/install/rclone-sync.timer" "$UNIT_DIR/rclone-sync.timer" atualizar

# Nome do remoto do rclone que o serviço usa (rclone.env tem prioridade sobre a unidade).
nome_do_remoto() {
  local linha="" valor
  if [[ -f "$CFG_DIR/rclone.env" ]]; then
    linha="$(grep -E '^BRAIN_RCLONE_REMOTE=' "$CFG_DIR/rclone.env" | tail -n 1 || true)"
  fi
  if [[ -z "$linha" ]]; then
    # só a linha Environment=, não o comentário que também menciona a variável
    linha="$(grep -oE '^Environment="BRAIN_RCLONE_REMOTE=[^"]+' "$SCRIPT_DIR/install/rclone-sync.service" | head -n 1 | sed 's/^Environment="//' || true)"
  fi
  valor="${linha#BRAIN_RCLONE_REMOTE=}"
  valor="${valor//[\"\']/}"
  printf '%s' "${valor%%:*}"
}

if (( MODO_TESTE )) && [[ -z "$SYSTEMCTL_DEFINIDO" ]]; then
  pulado "--home de teste" "o systemd real não é tocado (defina BRAIN_SYSTEMCTL para testar com um falso)"
elif ! command -v "$SYSTEMCTL" >/dev/null 2>&1; then
  pulado "sem systemctl" "não há systemd de usuário aqui"
else
  if (( APLICAR )); then
    "$SYSTEMCTL" --user daemon-reload
    ok "systemctl --user daemon-reload"
  else
    faria "systemctl --user daemon-reload"
  fi

  REMOTO="$(nome_do_remoto)"
  if ! command -v rclone >/dev/null 2>&1; then
    pulado "rclone ausente" "timer não habilitado; instale o rclone e veja docs/guias/celular.md"
  elif ! rclone listremotes 2>/dev/null | grep -Fxq -- "$REMOTO:"; then
    pulado "remoto \"$REMOTO\" não existe no rclone" "timer não habilitado; configure o Dropbox em docs/guias/celular.md (seção 3) e rode de novo"
  elif "$SYSTEMCTL" --user is-enabled rclone-sync.timer >/dev/null 2>&1; then
    ok "rclone-sync.timer já está habilitado"
  elif (( APLICAR )); then
    "$SYSTEMCTL" --user enable --now rclone-sync.timer
    reg set timer habilitado=true
    ok "rclone-sync.timer habilitado (sincroniza a cada 5 minutos)"
    if ! find "${XDG_CACHE_HOME:-$HOME/.cache}/rclone/bisync" -type f -print -quit 2>/dev/null | grep -q .; then
      aviso "o rclone bisync ainda não tem base: rode UMA vez o primeiro --resync (docs/guias/celular.md, seção 3.3), senão o timer falha."
    fi
  else
    faria "systemctl --user enable --now rclone-sync.timer (o remoto \"$REMOTO\" existe)"
  fi
fi

# --- 7. Automações do Orca --------------------------------------------------------------
passo "7. Automações do Orca (scripts/automations.sh; já existentes são puladas)"

# Nomes das automações que o Orca tem agora, um por linha.
nomes_orca() {
  "$ORCA_BIN" automations list --json 2>/dev/null | node -e '
    let t = ""; process.stdin.on("data", (d) => (t += d)).on("end", () => {
      let p; try { p = JSON.parse(t); } catch { return; }
      const itens = Array.isArray(p) ? p
        : [p?.result?.automations, p?.result?.items, p?.result, p?.automations, p?.items].find(Array.isArray) ?? [];
      for (const i of itens) if (i && typeof i.name === "string") console.log(i.name);
    });
  ' || true
}
if (( ! ORCA_UTIL )); then
  pulado "orca indisponível" "registre depois com scripts/automations.sh (veja o aviso do passo 1)"
elif (( MODO_TESTE )) && [[ -z "$ORCA_DEFINIDO" ]]; then
  pulado "--home de teste" "o Orca real não é tocado (defina ORCA_BIN para testar com um falso)"
elif (( APLICAR )); then
  # O registro só anota as automações que ESTE instalador criou: as que já existiam com o
  # mesmo nome (criadas por você ou por uma instalação anterior sem registro) ficam de fora.
  esperadas="$(bash "$SCRIPT_DIR/automations.sh" --dry-run 2>/dev/null | grep -oE -- '--name [^ ]+' | sed 's/^--name //' || true)"
  antes_orca="$(nomes_orca)"
  if saida="$(bash "$SCRIPT_DIR/automations.sh" 2>&1)"; then
    ok "automações registradas"
    while IFS= read -r linha; do [[ -n "$linha" ]] && printf '        %s\n' "$linha"; done <<<"$saida"
    depois_orca="$(nomes_orca)"
    while IFS= read -r nome; do
      [[ -n "$nome" ]] || continue
      if grep -Fxq -- "$nome" <<<"$depois_orca" && ! grep -Fxq -- "$nome" <<<"$antes_orca"; then
        reg add automacoes "$nome"
      fi
    done <<<"$esperadas"
  else
    aviso "scripts/automations.sh falhou: $saida"
  fi
else
  if saida="$(bash "$SCRIPT_DIR/automations.sh" --dry-run 2>&1)"; then
    nomes="$(grep -oE -- '--name [^ ]+' <<<"$saida" | sed 's/^--name //' | paste -sd ', ' - || true)"
    faria "registrar no Orca: ${nomes:-(nenhuma encontrada)}"
  else
    aviso "scripts/automations.sh --dry-run falhou: $saida"
  fi
fi

# --- 8. Instrução global das outras CLIs ------------------------------------------------
passo "8. Instrução global das outras CLIs (bloco entre marcadores; o resto do arquivo não é tocado)"
# Os dois caminhos podem ser trocados por variáveis de ambiente (usado nos testes).
LISTA_CAMINHOS="${BRAIN_AGENTS_PATHS:-$SCRIPT_DIR/install/agents-global.paths}"
TEXTO_GLOBAL="${BRAIN_AGENTS_MD:-$SCRIPT_DIR/install/agents-global.md}"
MARCA_INICIO='<!-- dev-second-brain:inicio -->'
MARCA_FIM='<!-- dev-second-brain:fim -->'

# aplicar_bloco <arquivo> <arquivo-com-o-bloco>
aplicar_bloco() {
  local alvo="$1" bloco="$2" novo n_ini n_fim l_ini l_fim backup acao=""
  if [[ -L "$alvo" ]]; then alvo="$(readlink -f -- "$alvo")"; fi

  if [[ ! -e "$alvo" ]]; then
    if (( APLICAR )); then
      gravar_atomico "$bloco" "$alvo"
      reg upsert instrucoes caminho "caminho=$alvo" "+criado=true"
      ok "criado: $alvo"
    else
      faria "criar $alvo com o bloco do dev-second-brain"
    fi
    return
  fi

  n_ini="$(grep -cxF -- "$MARCA_INICIO" "$alvo" || true)"
  n_fim="$(grep -cxF -- "$MARCA_FIM" "$alvo" || true)"
  novo="$(mktemp)"

  if [[ "$n_ini" == 0 && "$n_fim" == 0 ]]; then
    acao="acrescentar"
    {
      cat -- "$alvo"
      if [[ -s "$alvo" ]]; then
        [[ -z "$(tail -c1 -- "$alvo")" ]] || echo
        echo
      fi
      cat -- "$bloco"
    } > "$novo"
  elif [[ "$n_ini" == 1 && "$n_fim" == 1 ]]; then
    l_ini="$(grep -nxF -- "$MARCA_INICIO" "$alvo" | cut -d: -f1)"
    l_fim="$(grep -nxF -- "$MARCA_FIM" "$alvo" | cut -d: -f1)"
    if (( l_ini > l_fim )); then
      aviso "marcadores em ordem trocada em $alvo; não toquei"
      rm -f -- "$novo"
      return
    fi
    awk -v ini="$MARCA_INICIO" -v fim="$MARCA_FIM" -v bloco="$bloco" '
      $0 == ini { while ((getline l < bloco) > 0) print l; close(bloco); dentro = 1; next }
      $0 == fim { dentro = 0; next }
      !dentro { print }
    ' "$alvo" > "$novo"
  else
    aviso "marcadores incompletos ou repetidos em $alvo; não toquei (conserte à mão e rode de novo)"
    rm -f -- "$novo"
    return
  fi

  if cmp -s -- "$novo" "$alvo"; then
    ok "já está atualizado: $alvo"
  elif (( APLICAR )); then
    backup="$(fazer_backup "$alvo")"
    gravar_atomico "$novo" "$alvo"
    # Só o que ESTE instalador acrescentou entra no registro; um bloco que já existia
    # (só atualizado aqui) não é nosso e nunca será removido pelo desinstalador.
    if [[ "$acao" == "acrescentar" ]]; then
      reg upsert instrucoes caminho "caminho=$alvo" "+criado=false"
    fi
    ok "bloco gravado em $alvo (backup: $backup)"
  else
    faria "gravar o bloco do dev-second-brain em $alvo (com backup)"
  fi
  rm -f -- "$novo"
}

if [[ ! -f "$LISTA_CAMINHOS" || ! -f "$TEXTO_GLOBAL" ]]; then
  aviso "scripts/install/agents-global.paths e/ou agents-global.md ainda não existem; pulei este passo (rode de novo quando existirem)."
else
  bloco_tmp="$(mktemp)"
  {
    echo "$MARCA_INICIO"
    # tira só as linhas em branco do fim, para o arquivo final ficar estável
    sed -e ':a' -e '/^[[:space:]]*$/{$d;N;ba' -e '}' "$TEXTO_GLOBAL"
    echo "$MARCA_FIM"
  } > "$bloco_tmp"

  encontrou=0
  while IFS= read -r linha || [[ -n "$linha" ]]; do
    linha="${linha%%#*}"
    linha="${linha#"${linha%%[![:space:]]*}"}"
    linha="${linha%"${linha##*[![:space:]]}"}"
    [[ -n "$linha" ]] || continue
    encontrou=1
    caminho="${linha/#\~/$HOME}"
    aplicar_bloco "$caminho" "$bloco_tmp"
  done < "$LISTA_CAMINHOS"
  rm -f -- "$bloco_tmp"
  (( encontrou )) || aviso "agents-global.paths está vazio; nada a fazer neste passo."
fi

# --- 9. Servidor MCP --------------------------------------------------------------------
passo "9. Servidor MCP no Claude Code"
COMANDO_MCP="claude mcp add -s user dev-second-brain -- \"$REPO_DIR/node_modules/.bin/tsx\" \"$REPO_DIR/src/mcp-server.ts\""
if command -v claude >/dev/null 2>&1; then
  lista_mcp="$(timeout 60 claude mcp list 2>/dev/null || true)"
  if grep -q 'dev-second-brain' <<<"$lista_mcp"; then
    ok "dev-second-brain está registrado no Claude Code"
  else
    aviso "dev-second-brain não está registrado no Claude Code. Para registrar: $COMANDO_MCP"
  fi
else
  aviso "claude não encontrado; depois de instalar, registre o MCP: $COMANDO_MCP"
fi

# --- 10. Resumo -------------------------------------------------------------------------
passo "10. Resumo"
if (( APLICAR )); then
  echo "  Instalação aplicada. Para desfazer: scripts/desinstalar.sh --aplicar"
else
  echo "  Isto foi uma SIMULAÇÃO: nada foi alterado."
  echo "  Se o que viu acima está bom: scripts/install.sh --aplicar [--email <seu endereço>]"
fi

if (( ${#AVISOS[@]} > 0 )); then
  echo
  echo "  Pendências (${#AVISOS[@]}):"
  for item in "${AVISOS[@]}"; do
    printf '   - %s\n' "$item"
  done
fi

cat <<EOF

  O que só você pode fazer à mão:
   - Celular: criar a conta do Dropbox, o plugin Remotely Save e o Atalho
     "Anotar pendência", e configurar o remoto do rclone:  docs/guias/celular.md
   - Reiniciar o Claude Code, para ele ler os hooks novos.
   - Deixar o Orca aberto: as automações só rodam enquanto ele estiver aberto.
   - Abrir a pasta $BRAIN_HOME como vault no Obsidian.

  Guias:  README.md · docs/arquitetura.md · docs/guias/celular.md
EOF
