#!/usr/bin/env bash
# Funções de saúde dos scripts *-headless.sh. NÃO é executável sozinho: é carregado
# (source) por eles, que já definem `brain` e `claude_bin`.
#
# Por que existe: quando o Claude falha, o `brain` nem chega a ser chamado, então só o
# script sabe que deu errado. Antes ele escrevia "claude falhou" num log que ninguém lê.

motivo=""

# O Orca mata o precheck em 300 s, talvez sem dar chance de registrar nada. Por isso o script
# desiste antes, por conta própria, e registra. SECONDS conta desde o início do script.
prazo=${BRAIN_PRAZO_JOB:-270}
tempo_sobrando() { [ "$SECONDS" -lt "$prazo" ]; }

# Sem isto, um script morto por sinal chega ao trap de EXIT com $? = 0 e registraria "ok".
trap 'motivo="job interrompido"; exit 143' TERM INT HUP

# chamar_claude <args...>   (prompt no stdin)
# Deixa a resposta em $resposta. Se falhar, devolve 1 e deixa o porquê em $motivo:
# o CLI às vezes explica o erro no stdout (ex.: limite de uso), às vezes no stderr.
chamar_claude() {
    local erros codigo=0
    erros=$(mktemp)
    local resto=$((prazo - SECONDS))
    [ "$resto" -ge 1 ] || resto=1
    resposta=$(timeout -k 5 "$resto" "$claude_bin" "$@" 2>"$erros") || codigo=$?
    cat "$erros" >&2
    # O mise às vezes escreve no stdout, junto da resposta: sem isto iria parar na nota.
    resposta=$(grep -vE '^mise (~|/|by |⇢|█)' <<< "$resposta" || true)
    if [ "$codigo" -ne 0 ]; then
        # O mise imprime o log dele antes de tudo; o erro real vem no fim.
        motivo=$(printf '%s\n%s\n' "$(cat "$erros")" "$resposta" | grep -v '^mise' | tr '\n' ' ' || true)
        [ "${#motivo}" -gt 200 ] && motivo=${motivo: -200}
        if [ "$codigo" -eq 124 ] || [ "$codigo" -eq 137 ]; then
            motivo="tempo esgotado esperando o claude"
        else
            motivo="claude saiu com código $codigo: $motivo"
        fi
        echo "$motivo"
    fi
    rm -f "$erros"
    [ "$codigo" -eq 0 ]
}

# registrar_saude <componente> <ok|falha> [detalhe]
# Falhar ao registrar nunca derruba o job: avisa no log e segue.
registrar_saude() {
    "$brain" saude registrar "$@" || echo "não consegui registrar a saúde de $1"
}
