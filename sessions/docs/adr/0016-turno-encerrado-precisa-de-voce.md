# ADR-0016: um turno encerrado precisa de você, mesmo com segundo plano contado

status: accepted (22/12/2026)

Complementa a ADR-0014, em que uma aba parada com agente ou shell em segundo plano ficava em "rodando". Uma sessão que
terminou o turno perguntando algo ao William ficava escondida ali enquanto a contagem de agentes não zerasse.

- Turno encerrado (`Stop`) vai para **precisa de você**, com a pergunta, o erro ou o "terminou" de sempre. O chip de
  segundo plano continua no cartão.
- "Rodando" é o turno da própria sessão. Um hook com `agent_id` é de um subagente: não abre nem fecha esse turno.
- Um **feito** espera o segundo plano terminar: com agente contado, a sessão com prova continua em "rodando".
- Uma **permissão ou pergunta pendente** vem antes de qualquer prova de feito, gravada ou não. Entra aqui o "Run anyway?" de
  uma chamada que o modo automático bloqueou: ele aparece depois do `Stop`, com a aba ociosa e sem hook, e o sinal é o
  `toolDenialAskedLater` no resultado da última chamada do turno, no transcript. Nada é digitado nem fechado nessa aba.
- Uma **task finalizada** só prova o feito quando todo PR da sessão está mergeado ou fechado; um feito já gravado é
  retirado se um PR dela abre. Só o clique do William vale com PR aberto. Um PR apenas citado num pedido (para revisar,
  por exemplo) ou que o `gh` não lê há 15 min não segura o feito.
- Recusar o "Run anyway?" não deixa sinal: o cartão espera o próximo pedido ou o "marcar como feito".
- Agente sem sinal há 1 h continua vermelho, quando a sessão não tem uma pergunta ou um erro para mostrar.
