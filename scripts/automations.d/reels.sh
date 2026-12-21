# Análise dos Reels com o Gemini (carregado por scripts/automations.sh).
# Contrato: criar_automacao <nome> <trigger> <precheck> <prompt|-> [modelo]

# Job separado da caixa: uma análise leva ~3 min (vídeo inline no Gemini), e
# dentro do precheck da caixa travaria o resto. Roda aos :15 porque a caixa
# roda aos :00 e :30 e as duas usam a trava "reels": com --max 2 (~7 min) a
# análise termina antes da próxima caixa, que espera só 30 s pela trava.
# Timeout de 20 min: cobre 2 Reels com o pior caso do fetch (8 min cada).
criar_automacao \
    "brain-reels-analisar" \
    "15 7-23 * * *" \
    "$BRAIN reels analisar --max 2 >/dev/null 2>&1; exit 1" \
    "-" \
    "haiku" \
    "1200"
