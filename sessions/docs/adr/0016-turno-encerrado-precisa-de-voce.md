# ADR-0016: um turno encerrado precisa de você, mesmo com segundo plano contado

status: accepted (22/12/2026)

Complementa a ADR-0014, em que uma aba parada com agente ou shell em segundo plano ficava em "rodando". Uma sessão que
terminou o turno perguntando algo ao William ficava escondida ali enquanto a contagem de agentes não zerasse.

- Turno encerrado (`Stop`) vai para **precisa de você**, com a pergunta, o erro ou o "terminou" de sempre. O chip de
  segundo plano continua no cartão.
- "Rodando" é o turno da própria sessão. Um hook com `agent_id` é de um subagente: não abre nem fecha esse turno.
- Um **feito** espera o segundo plano terminar: com agente contado, a sessão com prova continua em "rodando".
- Agente sem sinal há 1 h continua vermelho, quando a sessão não tem uma pergunta ou um erro para mostrar.
