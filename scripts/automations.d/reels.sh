# Análise dos Reels: Gemini, ou Claude com frames e Whisper se ele falhar.
# Carregado por scripts/automations.sh.
# Contrato: criar_automacao <nome> <trigger> <precheck> <prompt|-> [modelo]

# Job separado da caixa: uma análise pode levar ~9 min no pior caso (Gemini
# lento, depois Whisper e Claude; os prazos estão em reels-analise.ts), e
# dentro do precheck da caixa travaria o resto. A meia hora é dividida em três,
# porque as etapas usam a trava "reels": caixa (:00/:30), análise (:10/:40) e
# avaliação (:20/:50). Um Reel novo fica pronto em ~20 min. O timeout de 10 min,
# o máximo que o Orca aceita, impede uma etapa de invadir a seguinte: por isso
# 1 Reel por rodada (até 34 por dia, das 7h às 23h).
criar_automacao \
    "brain-reels-analisar" \
    "10,40 7-23 * * *" \
    "$BRAIN reels analisar --max 1 >/dev/null 2>&1; exit 1" \
    "-" \
    "haiku" \
    "600"

# Avaliação com o Sonnet: ~20 s por Reel, ou ~45 s quando ele abre (só leitura) o
# repositório do projeto escolhido. Só PROPÕE: quem aplica é o botão Implementar
# da lateral, depois do ok do Heitor.
criar_automacao \
    "brain-reels-avaliar" \
    "20,50 7-23 * * *" \
    "$BRAIN reels avaliar --max 1 >/dev/null 2>&1; exit 1" \
    "-" \
    "haiku" \
    "600"
