#!/usr/bin/env bash
# Cópia diária do vault COM o histórico, para o Dropbox.
#
# O rclone-sync já leva as notas, mas não o `.git` nem o `.brain`: se o disco morresse, voltariam as
# notas de hoje sem o histórico, e o sistema esqueceria o que já processou. E sincronizar não é
# backup: uma nota apagada por engano some dos dois lados em 5 minutos.
#
# Restaurar: rclone copy dropbox:second-brain-backup/<arquivo> . && tar xf <arquivo>
#            git clone vault.bundle second-brain && cp -r estado second-brain/.brain
set -euo pipefail

repo_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
brain="${BRAIN_BIN:-$repo_dir/bin/brain}"
vault="${BRAIN_HOME:-$HOME/second-brain}"
destino="${BRAIN_BACKUP_REMOTE:-dropbox:second-brain-backup}"
manter=7

tmp=$(mktemp -d)
etapa="preparar"
ao_sair() {
    local codigo=$?
    rm -rf "$tmp"
    if [ "$codigo" -eq 0 ]; then
        "$brain" saude registrar backup ok || true
    else
        "$brain" saude registrar backup falha "parou em: $etapa" || true
    fi
}
trap ao_sair EXIT
# Sem isto, um script morto por sinal chega ao trap de EXIT com $? = 0 e registraria "ok".
trap 'etapa="$etapa (interrompido)"; exit 143' TERM INT HUP

etapa="conferir se há conversas importadas no histórico"
if [ -n "$(git -C "$vault" log --all --oneline -1 -- raw)" ]; then
    etapa="há conversas de raw/ no histórico do git, e elas não podem ir para o Dropbox"
    echo "$etapa" >&2
    exit 1
fi

etapa="empacotar o histórico"
git -C "$vault" bundle create -q "$tmp/vault.bundle" --all
git -C "$vault" bundle verify -q "$tmp/vault.bundle"

etapa="copiar o estado do brain"
mkdir "$tmp/estado"
# Fora: conversas em importação, travas e o que se refaz sozinho.
tar -C "$vault/.brain" --exclude=./import --exclude=./locks --exclude='./agenda-cache.json' \
    --exclude='./foco.json' --exclude='*.tmp' -cf - . | tar -C "$tmp/estado" -xf -

etapa="enviar para o Dropbox"
nome="second-brain-$(date +%F).tar"
tar -C "$tmp" -cf "$tmp/$nome" vault.bundle estado
meu='^[0-9]+;second-brain-[0-9]{4}-[0-9]{2}-[0-9]{2}\.tar$'
listar() { rclone lsf "$destino" --files-only --format sp --separator ';' | { grep -E "$meu" || true; }; }
# Na primeira vez a pasta ainda não existe, e isso não é falha.
maior=$(listar 2>/dev/null | sort -n | tail -1 | cut -d';' -f1) || maior=0
rclone copyto "$tmp/$nome" "$destino/$nome"
rclone check "$tmp" "$destino" --include "/$nome" --one-way -q

etapa="a cópia de hoje tem menos da metade da maior; as antigas ficaram, confira o vault"
[ "$(($(stat -c %s "$tmp/$nome") * 2))" -ge "${maior:-0}" ] || { echo "$etapa" >&2; exit 1; }

etapa="apagar cópias antigas"
# Só apaga nomes que este script cria, e só depois de a cópia nova estar conferida.
listar | cut -d';' -f2 | sort | head -n "-$manter" \
    | while IFS= read -r velho; do rclone deletefile "$destino/$velho"; done

echo "backup enviado: $nome ($(du -h "$tmp/$nome" | cut -f1))"
