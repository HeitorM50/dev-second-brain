#!/usr/bin/env bash
# Automações da revisão do log (tarefa "revisao").
#
# NÃO é executável sozinho: é carregado (source) por scripts/automations.sh, que já define
# BRAIN, ORCA e a função  criar_automacao <nome> <trigger> <precheck> <prompt|-> [modelo].
#
# O agente nunca edita arquivos do vault: tudo passa pelo CLI `brain revisar`.

# 1) Propõe, uma vez por dia às 20:00. O precheck só decide se há trabalho
#    (exit 0 = há projeto com log novo desde o cursor); sem log novo, o agente nem roda.
PROMPT_REVISAO_PROPOR=$(cat <<PROMPT
Você revisa o log dos projetos do Heitor e PROPÕE notas permanentes. Regras que valem o tempo todo:
- Nunca edite arquivos do vault diretamente. Use apenas comandos ${BRAIN}.
- Nunca rode "revisar aplicar", "revisar aprovar" nem "revisar descartar": aprovar é decisão do Heitor.
- Responda e escreva em português do Brasil.

Passo a passo:
1. Rode: ${BRAIN} revisar tem-novidade
   A saída lista os slugs dos projetos com log novo (um por linha).
2. Para CADA slug, rode: ${BRAIN} revisar contexto <slug>
   Ele imprime o log novo, os títulos das notas que já existem e o estado.md do projeto.
3. Extraia SÓ decisões e aprendizados de verdade:
   - decisão = uma escolha entre alternativas, com um porquê (ex.: "usar Redis em vez de Memcached porque…");
   - aprendizado = algo não óbvio que se descobriu e vale lembrar depois.
   Faça UMA proposta por decisão ou aprendizado. Nunca escreva um resumo do dia.
   Ignore mudança trivial (renomear, formatar, ajustar texto, rodar testes) e tudo o que já aparece
   em "Notas que já existem".
4. Envie as propostas do slug no stdin, em JSON, uma vez por slug:
   ${BRAIN} revisar propor <slug> <<'JSON'
   [
     { "tipo": "decisao", "titulo": "título curto", "conteudo": "o que ficou decidido, em markdown", "porque": "o motivo em uma frase" },
     { "tipo": "aprendizado", "titulo": "título curto", "conteudo": "o que se aprendeu, em markdown", "porque": "por que vale lembrar" }
   ]
   JSON
   O campo "tipo" é "decisao" ou "aprendizado". O campo "porque" é opcional, mas preencha sempre que souber.
5. Se um projeto não tiver nada que valha virar nota, ainda assim rode o propor com a lista vazia:
   ${BRAIN} revisar propor <slug> <<'JSON'
   []
   JSON
   Isso não cria proposta nenhuma; só avança o ponto até onde o log já foi lido, para o mesmo log
   não ser reanalisado amanhã.
PROMPT
)

criar_automacao "brain-revisao-propor" "0 20 * * *" "$BRAIN revisar tem-novidade" "$PROMPT_REVISAO_PROPOR" haiku

# 2) Aplica, a cada 15 minutos. Determinístico (sem IA, custo de cota zero): o próprio precheck
#    grava as notas aprovadas e termina com exit 1, então o agente nunca chega a rodar.
criar_automacao "brain-revisao-aplicar" "*/15 * * * *" "$BRAIN revisar aplicar; exit 1" -
