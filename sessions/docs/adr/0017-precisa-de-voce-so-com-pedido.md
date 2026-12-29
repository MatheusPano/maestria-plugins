# ADR-0017: "precisa de você" só com o que pede algo

status: accepted (29/12/2026)

Muda a ADR-0014 e a ADR-0016, em que toda aba parada sem prova de feito ia para "precisa de você". Com dezenas de abas
abertas, a maioria dos cartões da coluna só dizia "terminou", e a coluna deixou de dizer o que espera o William.

- **Precisa de você** é permissão ou pergunta na aba, pergunta ou bloqueio na resposta, erro, turno interrompido, agente
  sem sinal há 1 h e PR próprio aberto. Tudo ali é vermelho e conta no selo da lateral.
- **Terminou** é o turno que acabou sem pedir nada e a aba que ainda não recebeu pedido. Fica numa linha recolhida sob a
  coluna, com a contagem; um clique mostra os cartões, com os gerentes primeiro. Em `sessions_list` o estado é `ended`.
- O **gerente** está sempre no painel: na coluna quando pede algo, em "terminou" quando só parou.
- Aba parada há mais de **7 dias** sai do painel e das contagens, e a linha diz quantas são. Ela continua aberta e na
  lateral. Ficam, com qualquer idade, a permissão ou pergunta na aba, o PR aberto, o segundo plano vivo e o feito não visto.
- Como o que não é pedido fica recolhido, um pedido perdido some. O **detector** (`needsYouOf`) lê o fim da resposta, e não
  só a última frase: uma pergunta em qualquer frase dali, ou a vez passada sem pergunta ("a vez é sua", "espera o seu OK",
  "me avise quando"). Citação, hipótese ("se travar, me avisa"), promessa ("não faço sem o seu OK") e cortesia não contam.
  Segue por regra, sem modelo. Ele é medido em finais de turno reais, com metade dos casos fora da vista de quem o ajusta.
