# ADR-0012: notificação clicável pelo notify-send, complemento da ADR-0005

status: accepted (11/12/2026)

O `window.notify` do MaestrIA-rs só roda `notify-send -a maestria -- título corpo` e não devolve o clique, e o
MaestrIA-rs não muda (ADR-0004). No Linux o plugin dispara a notificação ele mesmo, com
`notify-send -a maestria -t 600000 -A default=Abrir`: o clique imprime `default` e o plugin abre a tela de Pedidos, onde o
pedido aparece na seção do estado dele (se a tela não abrir, a aba mais recente do pedido, ou a do gerente). Sem `notify-send`, com um sem `-A` (libnotify
antiga), ou fora do Linux, cai no `window.notify`, sem clique; uma falha passageira cai nele só naquela vez.

O `-A` implica `--wait`, então o processo fica vivo até o clique: expira em 10 min (`-t`, e o plugin mata o processo
pouco depois se ele não sair), é morto quando o pedido muda de estado e quando o plugin sai, e há no máximo um por
pedido. O plugin mata com SIGINT, que faz o `notify-send` fechar o próprio balão: o GNOME recusa o
`CloseNotification` vindo de outro remetente.

Cada evento (pedido, estado, momento) notifica uma vez só, guardado em `dataDir/pedido-notices.json` por 7 dias, e
reiniciar o plugin não repete. Uma pergunta nova notifica quando o pedido volta a "precisa de você" depois de
fazendo; o texto reescrito enquanto ele continua em "precisa de você" não notifica de novo. Feito marcado pelo William
não notifica.
