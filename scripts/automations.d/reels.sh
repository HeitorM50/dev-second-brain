# Análise dos Reels com o Gemini (carregado por scripts/automations.sh).
# Contrato: criar_automacao <nome> <trigger> <precheck> <prompt|-> [modelo]

# Job separado da caixa: uma análise leva ~3 min (vídeo inline no Gemini), e
# dentro do precheck da caixa travaria o resto. Roda aos :15 porque a caixa
# roda aos :00 e :30 e as duas usam a trava "reels": com --max 1 (~5 min) a
# análise termina antes da próxima caixa, que espera só 30 s pela trava.
# Timeout de 10 min, o máximo que o Orca aceita: por isso 1 Reel por rodada
# (até 17 por dia, das 7h às 23h).
criar_automacao \
    "brain-reels-analisar" \
    "15 7-23 * * *" \
    "$BRAIN reels analisar --max 1 >/dev/null 2>&1; exit 1" \
    "-" \
    "haiku" \
    "600"

# Avaliação com o Sonnet (sem ferramentas): ~20 s por Reel. Aos :45, fora dos
# horários da caixa (:00/:30) e da análise (:15), que usam a mesma trava.
# Só PROPÕE: item na inbox do front-supremo ou linha em reels/propostas.md.
criar_automacao \
    "brain-reels-avaliar" \
    "45 7-23 * * *" \
    "$BRAIN reels avaliar --max 3 >/dev/null 2>&1; exit 1" \
    "-" \
    "haiku" \
    "600"
