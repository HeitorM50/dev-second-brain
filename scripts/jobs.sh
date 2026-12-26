#!/usr/bin/env bash
# Jobs do segundo cérebro no systemd do usuário. Um arquivo por job em scripts/jobs.d/.
#
# Por que não no Orca: lá um job só não abria aba se terminasse em "exit 1", então dava certo e dava
# errado do mesmo jeito ("pulado"), e o horário perdido com o app fechado não voltava. Aqui cada
# execução tem resultado de verdade, o que foi perdido roda ao ligar, e a memória tem limite.
#
#   jobs.sh listar                 jobs, horários e se estão ligados
#   jobs.sh trocar <job>...        roda uma vez; se der certo, desliga o do Orca e liga o timer
#   jobs.sh instalar [<job>...]    igual, sem a execução de prova (instalação nova)
#   jobs.sh remover [<job>...]     desliga e apaga as unidades (não religa nada no Orca)
#   jobs.sh rodar <job>            o que o systemd chama
set -euo pipefail

SCRIPTS="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd -- "$SCRIPTS/.." && pwd)"
BRAIN="${BRAIN_BIN:-$REPO/bin/brain}"
JOBS="${BRAIN_JOBS_DIR:-$SCRIPTS/jobs.d}"
UNIDADES="${BRAIN_UNIT_DIR:-$HOME/.config/systemd/user}"
SYSTEMCTL="${BRAIN_SYSTEMCTL:-systemctl}"
MARCA="# Gerado por scripts/jobs.sh"

carregar() {
    [[ "$1" =~ ^[a-z][a-z-]*$ && -f "$JOBS/$1.job" ]] || { echo "job desconhecido: $1" >&2; exit 2; }
    descricao="" horario="" agente=0 rede=0 memoria=1G recuperar=1 limite=600
    # shellcheck source=/dev/null
    source "$JOBS/$1.job"
}
todos() { local f; for f in "$JOBS"/*.job; do basename "$f" .job; done; }

# --- Execução -----------------------------------------------------------------------------

# se_houver <args do brain>: segue se há trabalho e termina bem se não há. Os "precisa" do brain
# devolvem 1 para "nada a fazer" e 3 para erro. O Node que nem chega a carregar também sai com 1,
# daí olhar o stderr.
se_houver() {
    local codigo=0 erro
    erro=$("$BRAIN" "$@" 2>&1 >/dev/null) || codigo=$?
    [[ -z "$erro" ]] || printf '%s\n' "$erro" >&2
    [[ "$codigo" -ne 0 ]] || return 0
    if [[ "$codigo" -gt 1 ]] || grep -qE '^\s+at |Error:' <<< "$erro"; then exit "$codigo"; fi
    echo "nada a fazer"
    exit 0
}

rodar() {
    carregar "$1"
    cd "$REPO"
    if (( agente || rede )); then
        # Ao ligar o notebook, os jobs perdidos disparam antes do wi-fi.
        for _ in {1..30}; do getent hosts api.anthropic.com >/dev/null && break; sleep 2; done
    fi
    if (( agente )); then
        # Um agente por vez: vários claude juntos já levaram a máquina à falta de memória.
        exec 9>"${XDG_RUNTIME_DIR:-/tmp}/brain-agente.lock"
        flock -w 3600 9 || { echo "outro agente ocupou a vez por 1 h" >&2; exit 1; }
    fi
    # 9>&-: um filho esquecido não pode segurar a vez dos outros.
    BRAIN_PRAZO_JOB=$((limite - 30)) timeout -k 15 "$limite" "$SCRIPTS/jobs.sh" _executar "$1" 9>&-
}

# Chamado pelo systemd ao fim, inclusive quando o job foi morto (memória, tempo) e não pôde avisar.
fim() {
    local saude="${BRAIN_HOME:-$HOME/second-brain}/.brain/saude.json"
    if [[ "${SERVICE_RESULT:-success}" != success ]]; then
        "$BRAIN" saude registrar "job-$1" falha "${SERVICE_RESULT} ${EXIT_STATUS:-}; veja: journalctl --user -u brain-$1"
    elif grep -qs "\"job-$1\"" "$saude"; then
        "$BRAIN" saude registrar "job-$1" ok
    fi
}

# --- Instalação ---------------------------------------------------------------------------

# O systemd do usuário pode disparar antes de a sessão gráfica exportar o PATH.
caminho() {
    local p dirs=""
    for p in node claude orca-ide rclone ffmpeg yt-dlp git; do
        p=$(command -v "$p" 2>/dev/null) || continue
        p=$(dirname -- "$p")
        [[ ":$dirs:" == *":$p:"* ]] || dirs+="${dirs:+:}$p"
    done
    printf '%s' "$dirs:$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin"
}

escrever() { cat > "$1.tmp" && mv -- "$1.tmp" "$1"; } # conteúdo no stdin

unidades() {
    carregar "$1"
    mkdir -p -- "$UNIDADES"
    local u
    for u in "$UNIDADES/brain-$1".{service,timer}; do
        if [[ -e "$u" ]] && ! grep -qF "$MARCA" "$u"; then
            echo "$u não foi criado por este script; não toquei" >&2
            return 1
        fi
    done
    escrever "$UNIDADES/brain-$1.service" <<U
$MARCA: edite scripts/jobs.d/$1.job e rode de novo.
[Unit]
Description=Segundo cérebro: $descricao

[Service]
Type=oneshot
Environment="PATH=$(caminho)"
ExecStart="$SCRIPTS/jobs.sh" rodar $1
ExecStopPost=-"$SCRIPTS/jobs.sh" fim $1
MemoryMax=$memoria
Nice=10
# O limite do job é o do jobs.sh; este cobre também a espera pela vez.
TimeoutStartSec=5000
U
    escrever "$UNIDADES/brain-$1.timer" <<U
$MARCA: edite scripts/jobs.d/$1.job e rode de novo.
[Unit]
Description=Horário de: $descricao

[Timer]
OnCalendar=$horario
Persistent=$( (( recuperar )) && echo true || echo false)

[Install]
WantedBy=timers.target
U
}

orca_cli() {
    local bin
    bin=$(command -v "${ORCA_BIN:-orca-ide}" 2>/dev/null) || bin=""
    # /usr/bin/orca é o leitor de tela do GNOME. Desistir aqui deixaria os jobs do Orca IDE ligados.
    if [[ -z "$bin" || "$bin" == /usr/bin/orca ]] && [[ -z "${BRAIN_ORCA_SO_ESTE:-}" ]]; then
        bin=$(command -v orca-ide 2>/dev/null) || return 1
    fi
    [[ -n "$bin" && "$bin" != /usr/bin/orca ]] || return 1
    printf '%s' "$bin"
}

# Imprime os ids ligados no Orca com este nome. Falha se o Orca existe e não respondeu: sem essa
# resposta não dá para garantir que o job não vai rodar em dobro.
ligados_no_orca() {
    local bin
    bin=$(orca_cli) || return 0
    "$bin" automations list --json 2>/dev/null | NOME="brain-$1" node -e '
        const p = JSON.parse(require("fs").readFileSync(0, "utf8"));
        const l = p?.result?.automations;
        if (!Array.isArray(l)) process.exit(1);
        for (const a of l) if (a.name === process.env.NOME && a.enabled !== false) console.log(a.id);
    ' 2>/dev/null || { echo "o Orca não respondeu; abra o app e tente de novo. $1 ficou como estava." >&2; return 1; }
}

ligar() { # <job> <com prova?>
    local ids id
    ids=$(ligados_no_orca "$1") || return 1
    unidades "$1" || return 1
    "$SYSTEMCTL" --user daemon-reload
    if (( $2 )) && ! "$SYSTEMCTL" --user start "brain-$1.service"; then
        echo "$1 falhou na execução de prova; nada foi trocado. journalctl --user -u brain-$1" >&2
        return 1
    fi
    for id in $ids; do "$(orca_cli)" automations edit "$id" --disabled >/dev/null || return 1; done
    if [[ -n "$(ligados_no_orca "$1")" ]]; then echo "$1 continua ligado no Orca; não liguei o timer" >&2; return 1; fi
    if ! "$SYSTEMCTL" --user enable --now "brain-$1.timer" 2>/dev/null; then
        for id in $ids; do "$(orca_cli)" automations edit "$id" --enabled >/dev/null || true; done
        echo "não consegui ligar o timer de $1; o do Orca voltou" >&2
        return 1
    fi
    echo "ligado: brain-$1${ids:+ (o do Orca foi desligado, não apagado)}"
}

remover() {
    [[ -e "$UNIDADES/brain-$1.timer" ]] && grep -qF "$MARCA" "$UNIDADES/brain-$1.timer" || return 0
    "$SYSTEMCTL" --user disable --now "brain-$1.timer" >/dev/null 2>&1 || true
    rm -f -- "$UNIDADES/brain-$1.timer" "$UNIDADES/brain-$1.service"
    echo "removido: brain-$1"
}

acao="${1:-}"; shift || true
case "$acao" in
    rodar) rodar "$1" ;;
    _executar) carregar "$1"; job ;;
    fim) carregar "$1"; fim "$1" ;;
    listar)
        for j in $(todos); do
            carregar "$j"
            estado=$("$SYSTEMCTL" --user is-enabled "brain-$j.timer" 2>/dev/null) || estado="desligado"
            printf '%-18s %-26s %-10s %s\n' "$j" "$horario" "$estado" "$descricao"
        done ;;
    trocar | instalar | remover)
        [[ $# -gt 0 || "$acao" != trocar ]] || { echo "diga quais jobs trocar" >&2; exit 2; }
        [[ $# -gt 0 ]] || mapfile -t lista < <(todos)
        [[ $# -eq 0 ]] || lista=("$@")
        for j in "${lista[@]}"; do carregar "$j"; done
        falhas=0
        for j in "${lista[@]}"; do
            case "$acao" in
                trocar) ligar "$j" 1 ;;
                instalar) ligar "$j" 0 ;;
                remover) remover "$j" ;;
            esac || falhas=$((falhas + 1))
        done
        [[ "$acao" != remover ]] || "$SYSTEMCTL" --user daemon-reload
        exit $((falhas > 0)) ;;
    *) sed -n '2,/^set /p' "${BASH_SOURCE[0]}" | grep '^#' >&2; exit 2 ;;
esac
