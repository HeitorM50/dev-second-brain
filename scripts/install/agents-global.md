## Segundo cérebro (`brain` e MCP `dev-second-brain`)

- **No início da sessão:** rode `brain estado --com-notas`. Se a pasta atual pertencer a um projeto registrado, ele imprime o `estado.md` e os títulos das decisões já tomadas; caso contrário, não imprime nada.
- **Decisões passadas:** antes de propor ou mudar arquitetura, avise se o pedido contrariar um daqueles títulos e consulte a ferramenta MCP `search_notes` do servidor `dev-second-brain` (se estiver disponível nesta CLI).
- **Ao terminar um trabalho significativo:** registre no log com:
  ```bash
  brain log --titulo "<resumo curto>" <<'EOF'
  - Feito: ...
  - Decidido: ...
  - Próximo passo: ...
  EOF
  ```
- **Nunca edite `~/second-brain` diretamente.** Toda escrita no vault passa pelo CLI `brain` ou pelas ferramentas do servidor MCP.
