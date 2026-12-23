#!/usr/bin/env bash
# Prepara o Whisper local, usado na análise dos Reels quando o Gemini falha.
# Cria um ambiente Python separado (~360 MB) e baixa o modelo small (~460 MB) se faltar.
# Idempotente. Para desfazer: apagar ~/.local/share/second-brain/whisper
set -euo pipefail

DESTINO="$HOME/.local/share/second-brain/whisper"
command -v uv >/dev/null || { echo "Falta o uv. Para instalar: sudo pacman -S uv" >&2; exit 1; }

[[ -x "$DESTINO/bin/python" ]] || uv venv --python 3.12 "$DESTINO"
uv pip install --python "$DESTINO/bin/python" "faster-whisper==1.2.1"
"$DESTINO/bin/python" -I -c 'from faster_whisper import download_model; print("modelo em", download_model("small"))'
