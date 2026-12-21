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
