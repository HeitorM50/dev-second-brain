"""Transcreve áudio com o Whisper local. Uso: python -I transcrever.py <audio.pcm> <modelo>

O áudio chega cru (PCM de 16 bits, mono, 16 kHz), já convertido pelo ffmpeg. Assim não
dependemos do PyAV, o leitor de vídeo do faster-whisper, que quebra entre versões.
Chamado por src/vault/reels-whisper.ts; o ambiente vem de scripts/instalar-whisper.sh.
"""

import json
import sys

import numpy as np
from faster_whisper import WhisperModel

audio = np.fromfile(sys.argv[1], np.int16).astype(np.float32) / 32768
# int8 em 4 threads: ~20 s por minuto de vídeo e ~850 MB de RAM no notebook do Heitor.
modelo = WhisperModel(sys.argv[2], device="cpu", compute_type="int8", cpu_threads=4, local_files_only=True)
# O VAD corta trechos sem voz. Sem ele o Whisper inventa frases em música e silêncio.
trechos, _ = modelo.transcribe(audio, vad_filter=True, condition_on_previous_text=False)
print(json.dumps({"texto": " ".join(t.text.strip() for t in trechos)}))
