---
data: 2026-12-03
projeto: dev-second-brain
status: ativo
---

# Decisão: painel interativo é um plugin Obsidian próprio dentro do repo

_Registrado em 2026-12-03._

## O que ficou decidido
O nível interativo do painel (chat, fila, To-do, agenda) é um plugin próprio, `brain-painel`, em `obsidian-plugin/` neste repo: TypeScript + esbuild, bundle CJS, `isDesktopOnly`. O `npm run instalar` copia o build para `~/second-brain/.obsidian/plugins/brain-painel`.

## Por quê
- Botões que rodam programas (`brain`, `gh`, `orca-ide`) precisam de Node, que só um plugin tem.
- Fica versionado junto do motor, que é o código de que ele depende.
- Só desktop porque o iPhone não roda processos; lá o painel segue como callouts.

## Alternativas descartadas
- **Dataview/DataviewJS + Buttons**: não chama CLIs de forma segura e espalha a lógica pelo `.md`.
- **Repo separado para o plugin**: o contrato JSON com o motor ficaria em dois lugares.
- **App web fora do Obsidian**: o objetivo era o painel dentro do vault, como o do amigo (Aegis).
