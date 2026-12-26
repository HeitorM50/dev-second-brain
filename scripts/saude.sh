#!/usr/bin/env bash
# Funções de saúde dos scripts *-headless.sh. NÃO é executável sozinho: é carregado
# (source) por eles, que já definem `brain` e `claude_bin`.
#
# Por que existe: quando o Claude falha, o `brain` nem chega a ser chamado, então só o
# script sabe que deu errado. Antes ele escrevia "claude falhou" num log que ninguém lê.

motivo=""

# chamar_claude <args...>   (prompt no stdin)
# Deixa a resposta em $resposta. Se falhar, devolve 1 e deixa o porquê em $motivo:
# o CLI às vezes explica o erro no stdout (ex.: limite de uso), às vezes no stderr.
chamar_claude() {
    local erros codigo=0
    erros=$(mktemp)
    resposta=$("$claude_bin" "$@" 2>"$erros") || codigo=$?
    cat "$erros" >&2
    # O mise às vezes escreve no stdout, junto da resposta: sem isto iria parar na nota.
    resposta=$(grep -vE '^mise (~|/|by |⇢|█)' <<< "$resposta" || true)
    if [ "$codigo" -ne 0 ]; then
        # O mise imprime o log dele antes de tudo; o erro real vem no fim.
        motivo=$(printf '%s\n%s\n' "$(cat "$erros")" "$resposta" | grep -v '^mise' | tr '\n' ' ' || true)
        [ "${#motivo}" -gt 200 ] && motivo=${motivo: -200}
        motivo="claude saiu com código $codigo: $motivo"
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
