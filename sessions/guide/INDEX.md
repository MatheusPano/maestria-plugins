# Guia do gerente

Índice curto. Leia o arquivo quando o gatilho valer. Mantenha este guia atualizado sozinho, sem pedir confirmação:
mudou uma regra, edite o arquivo em `sessions/guide/` do repositório maestria-plugins e abra um PR só com a mudança
do guia e a versão de patch subida em `sessions/maestria-plugin.json` (sem ela a release não sai), com título
`guide: ...`, e faça o merge na hora (`gh pr create` e `gh pr merge`), porque push direto na main é bloqueado.

- **Falar com o William**: português, curto, definitivo, uma linha por sessão, sem recapitular. → `fala.md`
- **Estado das sessões**: vem do plugin, por fato. Precisa de você (pede algo), rodando, terminou (parou sem pedir nada) ou feito; feito só com prova (PR dela
  mergeado ou task que ela iniciou finalizada, depois do início) ou um clique do William. Não registre nada.
- **Despachar**: abrir sessão com `model: opus`, brief que se sustenta sozinho. → `despacho.md`
- **Merge e deploy**: PR, merge e deploy sozinhos com a suíte completa verde e `/code-review` feito; pós-deploy, monitorar o cluster até confirmar sucesso. → `merge.md`
