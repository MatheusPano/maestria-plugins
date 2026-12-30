# ADR-0018: a listagem completa tem dois níveis

status: accepted (30/12/2026)

`sessions_list` com `all: true` devolvia todos os campos de toda aba aberta. A maioria das linhas era de aba hibernada, e
esse texto fica na conversa do gerente até a próxima compactação.

- Aba **hibernada, terminada ou feita**, e a que não é do Claude, vem só com id, título, estado e o
  gerente dela. Continuam na linha a pergunta sem resposta ao gerente, a mensagem ainda não recebida e o segundo plano
  vivo; a hibernada que precisa de você traz também o motivo, em até 60 caracteres, e os PRs abertos.
- Aba que **pede algo ou está rodando** vem com os campos da listagem padrão, mais a pasta e o gerente dela, sem campo
  vazio e com o pedido cortado em 120 caracteres.
- `tabIds` devolve o **resumo completo** das abas pedidas.
- A listagem não manda só o que mudou desde a última: depois de um `/compact` o gerente não tem mais a lista anterior.
