# Automações do fluxo do celular (carregado por scripts/automations.sh).
# Contrato: criar_automacao <nome> <trigger> <precheck> <prompt|-> [modelo]

_PROMPT_CAIXA="Você processa a caixa de entrada de pendências do Heitor. Nunca edite arquivos do vault diretamente; use apenas o CLI brain.

1. Execute \`$BRAIN caixa pendentes --json\`. O JSON traz \`pendentes\` (\`[{ id, texto, quando }]\`) e \`projetos\` (\`[{ slug, nome, status }]\`).
2. Se \`pendentes\` estiver vazio, encerre sem fazer nada.
3. Para cada item de \`pendentes\`, produza um objeto no array JSON com:
   - \`id\`: exatamente o \`id\` recebido;
   - \`projeto\`: o \`slug\` do projeto correspondente pelo nome ou assunto, ou \`null\` se for pessoal ou não casar com nenhum projeto;
   - \`titulo\`: título curto, claro e acionável (sem repetir a data/hora no título);
   - \`data\` (opcional, formato \`AAAA-MM-DD\`): preencha se o texto trouxer prazo ou data, interpretando expressões relativas como \"hoje\", \"amanhã\", \"sexta\" ou \"dia 10\" em relação à data da entrada (\`quando\`), ou à data atual se \`quando\` for \`null\`;
   - \`hora\` (opcional, formato \`HH:MM\` em 24h): preencha apenas se o texto indicar horário.
4. Envie o array JSON diretamente para \`$BRAIN caixa aplicar\` via stdin (por exemplo com heredoc) e encerre."

criar_automacao \
    "brain-caixa" \
    "*/30 7-23 * * *" \
    "$BRAIN caixa tem-novidade" \
    "$_PROMPT_CAIXA" \
    "haiku"

criar_automacao \
    "brain-hoje" \
    "5 7 * * *" \
    "$BRAIN hoje; exit 1" \
    "-"

unset _PROMPT_CAIXA
