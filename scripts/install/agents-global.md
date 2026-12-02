## Segundo cérebro (`brain` e MCP `dev-second-brain`)

- **No início da sessão:** rode `brain estado`. Se a pasta atual pertencer a um projeto registrado, ele imprime o `estado.md` do projeto; caso contrário, não imprime nada.
- **Decisões passadas:** antes de propor ou mudar arquitetura, consulte a ferramenta MCP `search_notes` do servidor `dev-second-brain` (se estiver disponível nesta CLI).
- **Ao terminar um trabalho significativo:** registre no log com:
  ```bash
  brain log --titulo "<resumo curto>" <<'EOF'
  - Feito: ...
  - Decidido: ...
  - Próximo passo: ...
  EOF
  ```
- **Nunca edite `~/second-brain` diretamente.** Toda escrita no vault passa pelo CLI `brain` ou pelas ferramentas do servidor MCP.
