# ADR-0019: o cartão mostra cada subagente

status: accepted (30/12/2026)

O cartão mostrava só quantos agentes a sessão tinha. Quem divide o trabalho é o Claude; o painel mostra essa divisão.

- Cada subagente tem uma linha com **nome, o que está fazendo e há quanto tempo**. Os que rodam ficam à vista (até
  quatro); o clique no cabeçalho traz os demais e os que terminaram, com quanto cada um levou.
- Tudo sai de fatos: a chamada de ferramenta do subagente diz o que ele faz, `SubagentStop` e o `Stop` da sessão dizem
  que acabou, e os arquivos `subagents/agent-<id>` do Claude Code dão o nome e cobrem o agente cortado por um Esc, que
  não tem hook de fim: o `.meta.json` diz que ele parou, ou o transcript dele termina na interrupção.
- Um `SubagentStop` de agente nunca visto e sem arquivo é interno do Claude Code e não entra na lista.
- Um subagente aparece na **primeira ferramenta** que chama: o Claude Code não avisa a Maestria quando ele nasce.
- A lista vale do seu último pedido para cá: um pedido novo tira os que já terminaram.
- `sessions_list` não muda: a lista de agentes pesaria na conversa do gerente.
