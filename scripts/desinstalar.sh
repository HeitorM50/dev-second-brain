#!/usr/bin/env bash
# Desfaz o que scripts/install.sh pôs na máquina.
#
# Desfaz os passos 2 (link do brain), 5 (hooks do Claude Code), 6 (systemd/rclone),
# 7 (automações do Orca) e 8 (bloco nas instruções globais das outras CLIs).
#
# Só remove o que está no REGISTRO DE PROPRIEDADE (~/.config/second-brain/instalacao.json),
# que o install.sh grava com exatamente o que ele criou ou alterou. Algo que já existia antes
# da instalação (o mesmo link, um hook idêntico, unidades idênticas, automações com o mesmo
# nome, um arquivo que já tinha o bloco) nunca está no registro, então nunca é removido.
# SEM registro, o script só LISTA o que faria e sai sem remover nada.
#
# O que este script NUNCA faz:
#   - apagar o vault (notas, log, estado, pendências): são seus dados;
#   - apagar o .brain/config.json (o e-mail) nem o repositório;
#   - apagar um arquivo sem antes fazer backup (.bak-<data> ao lado);
#   - remover o que foi editado depois da instalação (as unidades têm o hash conferido).
# Como o instalador, SIMULA por padrão.

set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd -- "$SCRIPT_DIR/.." && pwd)"

usage() {
  cat <<'EOF'
Uso: scripts/desinstalar.sh [--aplicar] [--home <dir>]

Sem --aplicar, só SIMULA: mostra o que removeria e não altera nada.

Opções:
  --aplicar     Remove de verdade (com backup de todo arquivo alterado)
  --home <dir>  Usa <dir> no lugar do seu HOME (para testes). Com isto, o systemd e o
                Orca reais só são tocados se você definir BRAIN_SYSTEMCTL / ORCA_BIN.
  -h, --help    Mostra esta ajuda

Os dados do vault nunca são apagados.
EOF
}

APLICAR=0
HOME_ARG=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --aplicar) APLICAR=1; shift ;;
    --home)
      [[ $# -ge 2 ]] || { echo "--home precisa de um diretório" >&2; exit 2; }
      HOME_ARG="$2"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Argumento desconhecido: $1" >&2; usage >&2; exit 2 ;;
  esac
done

MODO_TESTE=0
if [[ -n "$HOME_ARG" ]]; then
  [[ -d "$HOME_ARG" ]] || { echo "--home: \"$HOME_ARG\" não é um diretório" >&2; exit 2; }
  HOME="$(cd -- "$HOME_ARG" && pwd)"
  export HOME
  MODO_TESTE=1
fi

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
    const resta = reg.link || reg.timer || h > 0 || ["arquivos", "automacoes", "jobs", "instrucoes"].some((k) => (reg[k] || []).length > 0);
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

# reg <op> ...: lê ou atualiza o registro (só grava com --aplicar e registro presente).
reg() { REG_REPO="$REPO_DIR" node -e "$REG_JS" "$REGISTRO" "$@"; }
# Registro ausente ou ilegível: não sabemos o que é nosso, então nada será removido.
SEM_REGISTRO=0

ORCA_DEFINIDO="${ORCA_BIN+definido}"
ORCA_BIN="${ORCA_BIN:-orca}"
SYSTEMCTL_DEFINIDO="${BRAIN_SYSTEMCTL+definido}"
SYSTEMCTL="${BRAIN_SYSTEMCTL:-systemctl}"
TSX="$REPO_DIR/node_modules/.bin/tsx"
AVISOS=()

passo()  { printf '\n%s\n' "$*"; }
ok()     { printf '  [ok] %s\n' "$*"; }
faria()  { printf '  [faria] %s\n' "$*"; }
pulado() { printf '  [pulado: %s] %s\n' "$1" "$2"; }
aviso()  { printf '  [aviso] %s\n' "$*"; AVISOS+=("$*"); }

carimbo() { date +%Y%m%d-%H%M%S-%3N; }

fazer_backup() {
  local alvo="$1" backup
  backup="$alvo.bak-$(carimbo)"
  cp -p -- "$alvo" "$backup"
  if (( ! SEM_REGISTRO )); then reg add backups "$backup"; fi
  printf '%s' "$backup"
}

gravar_atomico() {
  local origem="$1" destino="$2" tmp
  if [[ -L "$destino" ]]; then destino="$(readlink -f -- "$destino")"; fi
  tmp="$(dirname -- "$destino")/.$(basename -- "$destino").tmp.$$"
  cp -p -- "$destino" "$tmp"
  cat -- "$origem" > "$tmp"
  mv -- "$tmp" "$destino"
}

printf 'dev-second-brain — desinstalador\n'
printf '  repositório: %s\n' "$REPO_DIR"
printf '  HOME:        %s\n' "$HOME"
if (( APLICAR )); then
  printf '  modo:        APLICAR (faz backup de tudo que alterar)\n'
else
  printf '  modo:        SIMULAÇÃO (nada será alterado; use --aplicar para valer)\n'
fi
printf '  (os dados do vault nunca são apagados)\n'

hash_de() { sha256sum -- "$1" | cut -d' ' -f1; }

# Registro: precisa existir e ser um JSON válido; senão, só listamos.
if [[ ! -f "$REGISTRO" ]]; then
  SEM_REGISTRO=1
  aviso_registro="não achei o registro de instalação ($REGISTRO)"
elif ! reg tsv link caminho >/dev/null 2>&1; then
  SEM_REGISTRO=1
  aviso_registro="o registro de instalação ($REGISTRO) está ilegível"
fi
if (( SEM_REGISTRO )); then
  APLICAR=0
  echo
  aviso "$aviso_registro. Sem ele eu não sei o que é do instalador, então só LISTO o que faria (pelo que parece ser dele) e não removo nada."
fi

# --- 2. Link do brain -------------------------------------------------------------------
passo "2. Comando \`brain\` (link em ~/.local/bin)"
LINK_BRAIN="$HOME/.local/bin/brain"
ALVO_BRAIN="$REPO_DIR/bin/brain"
if (( SEM_REGISTRO )); then
  link_registrado="$LINK_BRAIN"$'\t'"$ALVO_BRAIN"   # palpite: o caminho que o instalador usaria
else
  link_registrado="$(reg tsv link caminho alvo)"
fi

if [[ -z "$link_registrado" ]]; then
  ok "o instalador não criou o link do brain; não mexi em $LINK_BRAIN"
else
  link_caminho="${link_registrado%%$'\t'*}"
  link_alvo="${link_registrado##*$'\t'}"
  if [[ ! -L "$link_caminho" && ! -e "$link_caminho" ]]; then
    ok "o link $link_caminho já não existe"
    if (( APLICAR )); then reg unset link; fi
  elif [[ -L "$link_caminho" && "$(readlink -- "$link_caminho")" == "$link_alvo" ]]; then
    if (( APLICAR )); then
      backup="$link_caminho.bak-$(carimbo)"
      mv -- "$link_caminho" "$backup"   # o "backup" de um link é o próprio link, renomeado
      reg add backups "$backup"
      reg unset link
      ok "link removido: $link_caminho (guardado em $backup)"
    else
      faria "remover o link $link_caminho (guardando-o como .bak)"
    fi
  else
    aviso "$link_caminho não é mais o link que o instalador criou; não mexi."
  fi
fi

# --- 5. Hooks do Claude Code ------------------------------------------------------------
passo "5. Hooks do Claude Code (tira só os comandos que o instalador registrou no settings.json)"
SETTINGS="$HOME/.claude/settings.json"
if [[ ! -f "$SETTINGS" ]]; then
  ok "sem $SETTINGS; nada a remover"
elif [[ ! -x "$TSX" ]]; then
  pulado "sem npm install" "a remoção de hooks usa o tsx"
else
  args=(--settings "$SETTINGS" --modelo "$SCRIPT_DIR/install/claude-hooks.json" --repo "$REPO_DIR" --remover)
  (( SEM_REGISTRO )) || args+=(--registro "$REGISTRO")
  (( APLICAR )) && args+=(--aplicar)
  saida="$("$TSX" "$SCRIPT_DIR/install/mesclar-hooks.ts" "${args[@]}" 2>&1)" || true
  while IFS= read -r linha; do
    printf '  %s\n' "$linha"
    if [[ "$linha" == "[aviso]"* ]]; then AVISOS+=("${linha#\[aviso\] }"); fi
  done <<<"$saida"
fi

# --- 6. systemd / rclone ----------------------------------------------------------------
passo "6. Sincronização do vault (timer e unidades do systemd)"
UNIT_DIR="$HOME/.config/systemd/user"
CFG_DIR="$HOME/.config/second-brain"

# O systemd real só é tocado fora do modo de teste (ou com um BRAIN_SYSTEMCTL falso).
PODE_SYSTEMCTL=1
if (( MODO_TESTE )) && [[ -z "$SYSTEMCTL_DEFINIDO" ]]; then PODE_SYSTEMCTL=0; fi
command -v "$SYSTEMCTL" >/dev/null 2>&1 || PODE_SYSTEMCTL=0

# Timer: só desligamos se foi o instalador quem o habilitou.
if (( SEM_REGISTRO )); then
  timer_nosso=""
  if (( PODE_SYSTEMCTL )) && [[ -e "$UNIT_DIR/rclone-sync.timer" ]] \
    && "$SYSTEMCTL" --user is-enabled rclone-sync.timer >/dev/null 2>&1; then timer_nosso="true"; fi
else
  timer_nosso="$(reg tsv timer habilitado)"
fi
if [[ "$timer_nosso" != "true" ]]; then
  ok "o instalador não habilitou o rclone-sync.timer; não mexi nele"
elif (( ! PODE_SYSTEMCTL )); then
  pulado "sem systemctl utilizável" "o timer não foi desligado (modo de teste ou systemd ausente)"
elif (( APLICAR )); then
  "$SYSTEMCTL" --user disable --now rclone-sync.timer >/dev/null 2>&1 || true
  reg unset timer
  ok "rclone-sync.timer desligado"
else
  faria "systemctl --user disable --now rclone-sync.timer"
fi

# Unidades e filtros: só os que o instalador copiou, e só se não foram editados depois (hash).
if (( SEM_REGISTRO )); then
  arquivos_registrados=""
  for par in "$SCRIPT_DIR/install/rclone-sync.service|$UNIT_DIR/rclone-sync.service" \
             "$SCRIPT_DIR/install/rclone-sync.timer|$UNIT_DIR/rclone-sync.timer" \
             "$SCRIPT_DIR/install/rclone-filtros.txt|$CFG_DIR/rclone-filtros.txt"; do
    origem="${par%%|*}"; destino="${par##*|}"
    if [[ -f "$destino" ]] && cmp -s -- "$origem" "$destino"; then
      arquivos_registrados+="$destino"$'\t'"$(hash_de "$destino")"$'\n'
    fi
  done
else
  arquivos_registrados="$(reg tsv arquivos caminho sha256)"
fi

removeu_arquivo=0
if [[ -z "$arquivos_registrados" ]]; then
  ok "o instalador não copiou nenhuma unidade nem filtro; nada a remover"
else
  while IFS=$'\t' read -r destino sha; do
    [[ -n "$destino" ]] || continue
    if [[ ! -e "$destino" ]]; then
      ok "já não existe: $destino"
      if (( APLICAR )); then reg del arquivos caminho "$destino"; fi
    elif [[ "$(hash_de "$destino")" != "$sha" ]]; then
      aviso "$destino foi editado depois da instalação; não removi."
    elif (( APLICAR )); then
      backup="$(fazer_backup "$destino")"
      rm -- "$destino"
      reg del arquivos caminho "$destino"
      removeu_arquivo=1
      ok "removido: $destino (backup: $backup)"
    else
      faria "remover $destino (com backup)"
    fi
  done <<<"$arquivos_registrados"
fi
if (( APLICAR && removeu_arquivo && PODE_SYSTEMCTL )); then
  "$SYSTEMCTL" --user daemon-reload >/dev/null 2>&1 || true
fi

# --- 7a. Jobs agendados -----------------------------------------------------------------
passo "7. Jobs agendados (só os timers que o instalador criou)"
if (( SEM_REGISTRO )); then
  jobs_registrados="$(for f in "$UNIT_DIR"/brain-*.timer; do [[ -e "$f" ]] && basename -- "$f" .timer | sed 's/^brain-//'; done || true)"
else
  jobs_registrados="$(reg tsv jobs)"
fi
if [[ -z "$jobs_registrados" ]]; then
  ok "o instalador não agendou nenhum job; nada a remover"
elif (( ! PODE_SYSTEMCTL )); then
  pulado "sem systemctl utilizável" "os timers brain-* não foram desligados"
else
  while IFS= read -r nome; do
    if (( ! APLICAR )); then
      faria "desligar e remover o timer brain-$nome"
    elif saida="$(BRAIN_UNIT_DIR="$UNIT_DIR" BRAIN_SYSTEMCTL="$SYSTEMCTL" "$SCRIPT_DIR/jobs.sh" remover "$nome" 2>&1)"; then
      reg del jobs - "$nome"
      ok "${saida:-brain-$nome já não existia}"
    else
      aviso "$saida"
    fi
  done <<<"$jobs_registrados"
fi

# --- 7b. Automações do Orca --------------------------------------------------------------
passo "7b. Automações do Orca de instalações antigas (só as que o instalador criou)"
ORCA_RESOLVIDO="$(command -v "$ORCA_BIN" 2>/dev/null || true)"

if (( SEM_REGISTRO )); then
  automacoes_registradas="$(for f in "$SCRIPT_DIR/jobs.d/"*.job; do echo "brain-$(basename -- "$f" .job)"; done)"
else
  automacoes_registradas="$(reg tsv automacoes)"
fi

if [[ -z "$automacoes_registradas" ]]; then
  ok "o instalador não criou nenhuma automação; nada a remover"
elif [[ -z "$ORCA_RESOLVIDO" ]]; then
  pulado "orca indisponível" "remova depois, pelo Orca, as automações que começam com \"brain-\""
elif [[ "$ORCA_RESOLVIDO" == "/usr/bin/orca" ]]; then
  pulado "orca é o leitor de tela" "use ORCA_BIN=orca-ide (ou o CLI do Orca IDE)"
elif (( MODO_TESTE )) && [[ -z "$ORCA_DEFINIDO" ]]; then
  pulado "--home de teste" "o Orca real não é tocado (defina ORCA_BIN para testar com um falso)"
else
  # id<TAB>nome das automações que o Orca tem agora e que estão na nossa lista.
  lista="$("$ORCA_BIN" automations list --json 2>/dev/null || true)"
  existentes="$(NOMES="$automacoes_registradas" LISTA="$lista" node -e '
    const nomes = new Set((process.env.NOMES ?? "").split("\n").filter(Boolean));
    let p;
    try { p = JSON.parse(process.env.LISTA ?? ""); } catch { process.exit(0); }
    const itens = Array.isArray(p) ? p
      : [p?.result?.automations, p?.result?.items, p?.result, p?.automations, p?.items].find(Array.isArray) ?? [];
    for (const i of itens) {
      if (i && nomes.has(i.name) && typeof i.id === "string") console.log(i.id + "\t" + i.name);
    }
  ')"
  while IFS= read -r nome; do
    [[ -n "$nome" ]] || continue
    id="$(awk -F'\t' -v n="$nome" '$2 == n { print $1; exit }' <<<"$existentes")"
    if [[ -z "$id" ]]; then
      ok "a automação $nome já não existe no Orca"
      if (( APLICAR )); then reg del automacoes - "$nome"; fi
    elif (( APLICAR )); then
      if "$ORCA_BIN" automations remove "$id" >/dev/null 2>&1; then
        reg del automacoes - "$nome"
        ok "automação removida: $nome"
      else
        aviso "não consegui remover a automação $nome ($id); remova pelo Orca."
      fi
    else
      faria "remover a automação $nome"
    fi
  done <<<"$automacoes_registradas"
fi

# --- 8. Bloco nas instruções globais ----------------------------------------------------
passo "8. Instrução global das outras CLIs (tira só o bloco entre os marcadores)"
# Pode ser trocado por variável de ambiente (usado nos testes); só vale sem registro.
LISTA_CAMINHOS="${BRAIN_AGENTS_PATHS:-$SCRIPT_DIR/install/agents-global.paths}"
MARCA_INICIO='<!-- dev-second-brain:inicio -->'
MARCA_FIM='<!-- dev-second-brain:fim -->'

# remover_bloco <arquivo> <criado: true|false|?>
#   criado=true: o instalador criou o arquivo; se só sobrar o bloco, o arquivo some (com backup)
#   criado=false: o arquivo já existia; só o bloco sai
remover_bloco() {
  local alvo="$1" criado="$2" novo n_ini n_fim backup
  if [[ -L "$alvo" ]]; then alvo="$(readlink -f -- "$alvo")"; fi
  if [[ ! -f "$alvo" ]]; then
    ok "sem $alvo; nada a remover"
    if (( APLICAR )); then reg del instrucoes caminho "$1"; fi
    return
  fi

  n_ini="$(grep -cxF -- "$MARCA_INICIO" "$alvo" || true)"
  n_fim="$(grep -cxF -- "$MARCA_FIM" "$alvo" || true)"
  if [[ "$n_ini" == 0 && "$n_fim" == 0 ]]; then
    ok "sem bloco do dev-second-brain em $alvo"
    if (( APLICAR )); then reg del instrucoes caminho "$1"; fi
    return
  fi
  if [[ "$n_ini" != 1 || "$n_fim" != 1 ]]; then
    aviso "marcadores incompletos ou repetidos em $alvo; não toquei (remova o bloco à mão)"
    return
  fi

  novo="$(mktemp)"
  # Tira o bloco e a linha em branco que o instalador pôs antes dele.
  awk -v ini="$MARCA_INICIO" -v fim="$MARCA_FIM" '
    { linhas[NR] = $0 }
    END {
      for (i = 1; i <= NR; i++) { if (linhas[i] == ini) a = i; else if (linhas[i] == fim) b = i }
      if (a > 0 && b > a) {
        if (a > 1 && linhas[a - 1] == "") a--
        for (i = 1; i <= NR; i++) if (i < a || i > b) print linhas[i]
      } else {
        for (i = 1; i <= NR; i++) print linhas[i]
      }
    }
  ' "$alvo" > "$novo"

  if (( APLICAR )); then
    backup="$(fazer_backup "$alvo")"
    if [[ "$criado" == "true" && -z "$(tr -d '[:space:]' < "$novo")" ]]; then
      rm -- "$alvo"
      ok "removido $alvo (o instalador o criou e só tinha o bloco; backup: $backup)"
    else
      gravar_atomico "$novo" "$alvo"
      ok "bloco removido de $alvo (backup: $backup)"
    fi
    reg del instrucoes caminho "$1"
  else
    faria "remover o bloco do dev-second-brain de $alvo (com backup)"
  fi
  rm -f -- "$novo"
}

if (( SEM_REGISTRO )); then
  if [[ ! -f "$LISTA_CAMINHOS" ]]; then
    pulado "sem agents-global.paths" "sem registro, não sei quais arquivos o instalador alterou"
  else
    while IFS= read -r linha || [[ -n "$linha" ]]; do
      linha="${linha%%#*}"
      linha="${linha#"${linha%%[![:space:]]*}"}"
      linha="${linha%"${linha##*[![:space:]]}"}"
      [[ -n "$linha" ]] || continue
      remover_bloco "${linha/#\~/$HOME}" "?"
    done < "$LISTA_CAMINHOS"
  fi
else
  instrucoes_registradas="$(reg tsv instrucoes caminho criado)"
  if [[ -z "$instrucoes_registradas" ]]; then
    ok "o instalador não acrescentou nenhum bloco; nada a remover"
  else
    while IFS=$'\t' read -r caminho criado; do
      [[ -n "$caminho" ]] || continue
      remover_bloco "$caminho" "$criado"
    done <<<"$instrucoes_registradas"
  fi
fi

# --- Resumo -----------------------------------------------------------------------------
# Se não sobrou nada no registro, ele mesmo é guardado como backup (nunca apagado).
if (( APLICAR )) && ! reg vazio; then
  :
elif (( APLICAR )); then
  backup="$REGISTRO.bak-$(carimbo)"
  mv -- "$REGISTRO" "$backup"
  echo
  echo "  Registro de instalação encerrado: $backup"
fi

passo "Resumo"
if (( SEM_REGISTRO )); then
  echo "  SEM REGISTRO: nada foi removido. Rode o instalador (ele cria o registro) ou remova à mão o que a lista acima mostra."
elif (( APLICAR )); then
  echo "  Desinstalação aplicada. O vault e o .brain/config.json continuam intactos."
else
  echo "  Isto foi uma SIMULAÇÃO: nada foi alterado. Para valer: scripts/desinstalar.sh --aplicar"
fi
if (( ${#AVISOS[@]} > 0 )); then
  echo
  echo "  Pendências (${#AVISOS[@]}):"
  for item in "${AVISOS[@]}"; do printf '   - %s\n' "$item"; done
fi
echo
echo "  Também fica por sua conta: o registro do MCP (\`claude mcp remove dev-second-brain\`),"
echo "  se quiser tirar a busca do Claude Code."
