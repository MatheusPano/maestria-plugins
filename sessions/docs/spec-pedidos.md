# Spec: Pedidos (sessions 3.x)

Partida: sessions 2.1.x. Entrevista com o William em 10/12/2026. Decisões em `docs/adr/0001`–`0009`.

## Problema

Em 07–10/12 o William fez umas 30 perguntas de status ("o Ceph foi atualizado?", "o curso 3966 já tem
questionário?" três vezes, "o que aconteceu com a sessão da transcrição?"). O painel mostra sessões; ele
pensa em pedidos. Nada diz o que começou, o que terminou e o que espera por ele.

## Modelo

**Pedido**: uma coisa que o William pediu. Campos: `id`, `title` (curto), `text` (trecho da mensagem),
`kind` (`work` | `question`), `state`, `manager` (tabId do gerente ou `null` = avulso), `sessions[]`,
`task`, `prs[]`, `createdAt`, `startedAt`, `doneAt`, `doneBy` (`fact` | `model` | `user`), `doneQuote`,
`needs` (texto exato do que precisa do William), `updatedAt`.

Estados: `queued` → `doing` → `done`, com `needs_you` e `stuck` em qualquer ponto do meio.
Rótulos na UI: na fila, fazendo, feito ✓, precisa de você, travou.

Persistência em `dataDir/pedidos.json`; histórico diário junto dos relatórios.

## Registro (ADR-0002)

Ferramenta MCP `sessions_pedidos_register({ items: [{title, text, kind, updates?: id}] })`, disponível a toda sessão.
O gerente quebra a mensagem do William em pedidos; uma sessão que recebe mensagem direta registra ela mesma.
Correção de um pedido existente passa `updates` em vez de criar outro. `sessions_pedidos_attach({id, session?, task?,
pr?})` liga sessão, task e PR. O lembrete de registrar vem de um hook `UserPromptSubmit` curto (~30 tokens),
instalado pelo plugin no `settings.json` do usuário (ADR-0010).

## Feito (ADR-0003)

1. Fato: task FINISHED, PR merged, deploy registrado.
2. Sem fato, no `Stop` da sessão ligada, um modelo pequeno lê a última resposta e decide, guardando a frase em
   `doneQuote`. O modelo é um `claude -p` no Haiku (ADR-0011).
3. O William corrige com um clique (✓ ou reabrir); `doneBy: user` vence os outros.

Pedido `work` ganha task no Wiboor ao ser registrado, e ela fecha quando o pedido fica `done` (ADR-0009).

## Travou e esquecido (ADR-0006)

`stuck`: erro (`StopFailure`), crash da sessão, ou `doing` há 20 min sem nenhum `PostToolUse`.
Aberto há mais de 24 h sem `done` nem `needs_you`: vermelho no topo, e o plugin manda ao gerente
"retome ou pergunte ao William se ainda vale" (uma vez por pedido por dia).

## Tela (ADR-0004)

Tela própria do plugin, juntando todos os gerentes: **Precisa de você** (com o texto exato e botão para a aba),
**Fazendo** (o que roda agora e há quanto tempo), **Feito hoje**. Cada gerente mostra também sua lista
"Pendente" no topo do cartão. Nada estoura 220 px. O MaestrIA-rs não muda.

## Notificações (ADR-0005)

`window.notify` para começou, feito, travou e precisa de você. Clicar abre a tela no pedido: no Linux pelo
`notify-send -A` do próprio plugin, que devolve o clique (ADR-0012).

## Guia do gerente (ADR-0007)

`sessions/guide/INDEX.md` é um índice curto que aponta para arquivos pequenos. O plugin entrega o índice a todo
gerente que abre; o gerente mantém o guia atualizado sozinho, abrindo um PR só com a mudança do guia e
fazendo o merge na hora (`gh pr create` e `gh pr merge`).

## Suíte (ADR-0008)

Local, sem CI. maestria-plugins ganha `package.json` com ESLint, Prettier e `npm test`
(`node --test test/*.test.js`); `npm run check` roda tudo. MaestrIA-rs: `make clippy test`.
Merge só com a suíte toda verde.

## Fatias

1. **Núcleo** (sozinha, primeiro): `package.json` + ESLint + Prettier + `npm run check`; modelo de Pedido e
   persistência; `sessions_pedidos_register` / `sessions_pedidos_attach`; hook `UserPromptSubmit`; ligação com Wiboor.
2. Em paralelo, depois do núcleo mergeado:
   - **Tela**: tela global e "Pendente" por gerente.
   - **Notificações** e correção por clique.
   - **Travou + 24 h** e decisão de feito por modelo.
   - **Guia injetado** no gerente.
