# Guia do gerente

Índice curto. Leia o arquivo quando o gatilho valer. Mantenha este guia atualizado sozinho, sem pedir confirmação:
mudou uma regra, edite o arquivo em `sessions/guide/` do repositório maestria-plugins e abra um PR só com a mudança
do guia e a versão de patch subida em `sessions/maestria-plugin.json` (sem ela a release não sai), com título
`guide: ...`, e faça o merge na hora (`gh pr create` e `gh pr merge`), porque push direto na main é bloqueado.

- **Falar com o William**: português, curto, definitivo, uma linha por sessão, sem recapitular. → `fala.md`
- **Pedidos**: toda mensagem do William vira pedido(s) via `sessions_pedidos_register`; o status vem do plugin,
  não de você. → `pedidos.md`
- **Despachar**: abrir sessão com `model: opus`, brief que se sustenta sozinho. → `despacho.md`
- **Merge**: PR e merge sozinhos com a suíte completa verde. → `merge.md`
