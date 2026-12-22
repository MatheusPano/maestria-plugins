# ADR-0015: um feito fica no painel até ser visto, com o resumo de como ficou

status: accepted (22/12/2026)

Complementa a ADR-0014, em que a coluna de feitos mostrava só o dia corrente e a aba de um feito fechava assim que saía
da tela. Um feito das 20h sumia no dia seguinte sem o William ver, e o cartão só dizia a prova.

- A coluna mostra os feitos de hoje mais todo feito atual **não visto**, de qualquer dia, com a data. Um feito não visto
  não é esquecido pela limpeza de duas semanas.
- **Visto** (`done.seen` em `sessions.json`) é um gesto do William: ir à aba, sair dela depois do feito, abrir a resposta
  pelo cartão, retomar a conversa, "marcar como visto" ou ter marcado como feito. A aba em foco quando o plugin sobe não
  conta: o restart a restaura sozinho. A Maestria não avisa a troca de foco, então o plugin pergunta a aba em foco a
  cada 2 s enquanto há um feito não visto com a aba aberta.
- A aba de um feito só fecha sozinha depois de visto.
- O resumo sai da última resposta por regra, sem modelo: o começo dela e a primeira frase adiante que diz o que ficou em
  aberto. O clique abre a resposta inteira num modal. Um feito reaberto guarda a resposta com que terminou.
- `sessions.json` passa a `v: 2`. Num arquivo `v: 1`, que não registrava o visto, os feitos de antes do último dia com
  feitos entram como vistos.
