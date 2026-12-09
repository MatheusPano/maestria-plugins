# Spec: revamp do plugin sessions

Versão de partida: sessions 1.8.0 (PR #34). Entrevista com o William em 04–09/12/2026; desenho no doop
(canvas "Maestria · sessions revamp", https://doop.design/c/2CATUAebrx: quadro, relatórios e cartão de 220 px).

## Problema

- Sessões somem e não fica registrado se o trabalho foi feito, se a sessão desistiu ou se morreu.
- O reboot de 03/12 08:15 e o de 05/12 12:39 mataram todas as abas e nada registrou como cada uma terminou: a aba
  que some só entra no histórico quando duas leituras seguidas do mesmo processo do plugin mostram a falta dela
  (`closedByYou`), e depois de reiniciar não há leitura anterior. As abas restauradas aparecem como "encerradas"
  quando só estão hibernadas.
- O estado vem do cartão que o gerente escreve. Isso gasta token a cada aviso `[sessions]`, atrasa e mente:
  "parou? parada há 6 min, mas o cartão dizia que estava trabalhando" numa sessão que terminou o turno com o
  PR #149 aberto.
- O cabeçalho do cartão estoura a coluna estreita, e os botões somem cortados.

## Princípio

O estado e o relatório saem de **eventos e fatos**, de forma determinística: hooks do Claude Code, ciclo de vida da
aba, `git`, `gh` e Wiboor. O modelo nunca é a fonte do estado e não escreve cartão. A conversa de IA para IA só
existe quando há colaboração de verdade, e começa sempre por um pedido explícito.

## Glossário

- **Conversa**: um `sessionId` do Claude Code. Uma aba pode ter várias ao longo do tempo (`/clear`, retomar).
- **Fato**: algo que o plugin observa sem interpretar texto (hook, status da aba, PR no `gh`, task no Wiboor,
  `btime` da máquina, `git log`).
- **Fim**: o momento em que uma conversa deixa de ter processo vivo ou a aba dela fecha.
- **Relatório**: o registro de um fim, escrito só pelo plugin.

## Decisões

### Estados (P1, P4 e direção D do brainstorm)

O quadro tem duas colunas, e nenhum estado leva "?".

| estado | quando (fatos) |
|---|---|
| **Rodando** | turno aberto pelos hooks (`UserPromptSubmit`/`PreToolUse` sem `Stop`), ou agente ou comando em segundo plano |
| **Sua vez** | qualquer outro caso de conversa viva, com o motivo abaixo |

O motivo de "Sua vez" é escolhido nesta ordem de prioridade:
1. permissão ou pergunta na aba (`needsYou`, `waitingPermission`/`waitingAnswer`);
2. interrompida (o processo morreu no meio do turno, ver Reboot): "interrompida pelo reboot de 05/12 12:39, continuar?";
3. erro (`StopFailure`);
4. PR aberto citado pela conversa: "revisar/mergear PR #149", com o CI;
5. a resposta termina em pergunta;
6. "terminou o turno".

Os motivos 1 a 4 contam no vermelho (badge, contagem do gerente). Os motivos 5 e 6 ficam no fim da coluna, sem
vermelho. Um "Sua vez" com mais de `staleAfter` horas (24) vai para o grupo "paradas", dobrado, como na 1.8.0.

O que encerrou sai do quadro e vai para Relatórios.

### Como uma conversa terminou (P3, P6)

| resultado | fatos |
|---|---|
| **concluiu** | a task do Wiboor (`TASK#n`/`BUG#n` do título ou da branch) está finalizada, ou todos os PRs citados estão mergeados e nenhum está aberto |
| **encerrada por você** | aba fechada sem task iniciada e sem PR aberto |
| **parou sem concluir** | aba fechada com PR aberto ou com a task ainda iniciada |
| **interrompida** | o processo morreu com o turno aberto (`busy` dos hooks), sem reboot |
| **reboot** | `btime` da máquina (`/proc/stat`) mais novo que o último evento da conversa; o texto diz "no meio do turno" ou "ociosa" |
| **crash** | o processo morreu sem reboot e fora de turno |

Hibernar uma conversa ociosa não é fim. Uma aba restaurada hibernada nunca aparece como "encerrada".

### Relatórios (P6, P10)

- Uma linha por fim de conversa, com a chave `sessionId` e o dia do fim. Retomar uma conversa interrompida acrescenta
  "retomada em DD/MM HH:MM" à linha antiga, e o próximo fim gera uma linha nova.
- A fonte fica em `~/.maestria-rs/plugin-data/maestria.sessions/reports/AAAA-MM-DD.json`, e
  `AAAA-MM-DD.md` é a visão, reescrita por inteiro a cada evento. Escrita atômica (arquivo temporário +
  `rename`). Nada expira.
- Enquanto a conversa está viva, o plugin mantém um rascunho em `reports/live.json`, atualizado a cada `Stop`,
  com o mesmo conteúdo. No fim, o rascunho vira linha do dia. Depois de um reboot, o rascunho da conversa morta
  vira a linha "reboot".
- Campos: hora do fim, resultado, gerente, nome da aba, `sessionId`, pasta, branch, objetivo (primeiro prompt,
  até 500 caracteres), último pedido e última resposta (até 300 cada), última ação (ferramenta), commits (`git log`
  da branch na pasta, do início ao fim da conversa, com aviso de "não enviados"), PRs (criados ou citados, com o
  estado do `gh`), task (número e estado no Wiboor), início, fim, duração, turnos, tokens, retomada.
- O `.md` do dia segue o formato:

```markdown
# Sessões · 2026-12-05 (sexta)
concluiu 3 · parou sem concluir 1 · interrompida 4 (reboot 12:39)

## 12:39 · ▲ TASK#95420 relatório de vendas CSV — interrompida pelo reboot, no meio do turno
- gerente: tarefas · aba: [S] relatório de vendas · sessionId: 3f2a…
- pasta: /var/www/cefis-lms · branch: feature/TASK#95420
- objetivo: gera o CSV mensal das vendas e abre PR
- último pedido: roda os testes de novo
- última ação: Bash · npm test -- export (12:38)
- última resposta: "Ajustei o separador; rodando os testes."
- commits: 2 (a1b2c3d, e4f5a6b), não enviados
- PRs: —
- task: TASK#95420 (iniciada)
- início 09:12 · fim 12:39 · 3 h 27 · 41 turnos · 1,2 M tokens
- retomada: 07/12 08:46
```

- No painel, a visão **Relatórios** substitui "terminaram hoje" e o "Histórico das fechadas": um dia por vez, com
  "‹ ontem", seletor de data, contagem por resultado e retomar em cada linha.
- As entradas de `links.history` viram linhas nos dias delas, uma única vez, com o resultado que os dados permitirem
  ("fechada" quando não há como saber).

### Reboot e retomada (P6, P7)

- Ao abrir, o plugin compara o `btime` com o último evento de cada conversa: a que estava em turno vira
  "interrompida pelo reboot de DD/MM HH:MM, no meio do turno", e a que estava parada, "ociosa, reboot DD/MM HH:MM".
- As abas restauradas de conversas mortas por reboot ou crash são retomadas sozinhas com `claude --resume <sessionId>`
  sem prompt (sem custo de token), em lotes de 4.
- A interrompida no meio do turno fica em "Sua vez: interrompida, continuar?". Um clique manda "continue de onde
  parou"; nada é enviado sozinho.
- O MaestrIA-rs expõe, na aba restaurada, que o ptyd morreu e quando, e aceita retomar sem prompt. O plugin decide
  quem retomar e grava o relatório.

### Fechamento da aba (P5)

- A aba fecha sozinha só quando a conversa **concluiu** (por fato) e está parada, fora de foco e fora da tela. Isso
  gera uma notificação e o relatório.
- Qualquer outro caso espera você. Fechar grava o relatório.
- Retomar a partir de um relatório abre a conversa numa aba e a devolve ao quadro.

### Cartão (P4) e layout

- Linha 1: marca do gerente, task, nome (trunca com reticências), selo de estado e há quanto tempo.
- "você pediu": o último prompt (seu ou do gerente), numa linha. No expandido, completo.
- Motivo: só em Sua vez.
- "respondeu": a última resposta resumida; em Rodando, "agora: <ferramenta atual>".
- Rodapé: branch, commits, PRs com o CI, e os botões (ir para a aba, responder ou mensagem, ⋯).

**Critério de aceite de todo cartão e de todo layout:** com a coluna em largura mínima (220 px), nada sai da
caixa. O título trunca com reticências, os chips e o selo quebram linha, e os botões ficam sempre visíveis,
quebrando linha em vez de cortar. Um teste de layout percorre cada variante de cartão e cada coluna em 220 px e
falha se algum elemento passar da borda.

### Gerente (P2, P8)

- O gerente acorda só por pedido explícito: a sessão chama `sessions_ask_manager` (dúvida de escopo, conflito com
  outra sessão, pedido de outra tarefa), ou você escreve para ele.
- Saem: o aviso `[sessions]`, o `relay` (fila, digest, intervalo), o `sessions_card` e o `cardAuto`.
- Ficam: `sessions_open`, `sessions_send`, `sessions_close` e `sessions_rename`.
- `sessions_list` devolve, por sessão, o estado deduzido e o motivo, "você pediu", "respondeu", PRs, task e branch.
- Uma pergunta do gerente para você aparece como "Sua vez" do próprio gerente, pela mesma regra.

### Lateral, limpeza e diagnóstico (P9)

- A árvore continua, com cada gerente e as sessões dele. Cada linha mostra o estado deduzido e o motivo
  ("▲ #95538 · Sua vez · PR #149"). "Sua vez" primeiro, depois Rodando, e o grupo "paradas" dobrado.
- "Fechar abas paradas" usa um critério só: Sua vez há mais de N dias. Fechar por ali grava "encerrada por você".
- O doctor ganha mais um aviso: conversa viva sem hook há mais de 10 min com a aba ativa. Sem hooks, não há estado.

## Decisões tomadas sem pergunta (autonomia dada em 09/12)

- O spec mora em `sessions/docs/`, porque o repo não tem pasta `docs/` na raiz.
- O estado do PR vem do `gh pr view --json state,mergedAt,statusCheckRollup`, num cache de 3 min por URL, o mesmo
  intervalo do CI de hoje.
- O estado da task vem do `GET /tasks?search=<n>` da API pública do Wiboor, com a chave de
  `~/.config/wiboor/config.json`. Sem chave, o resultado não usa a task e o diagnóstico avisa.
- A pergunta no fim da resposta é detectada pela última linha não vazia terminando em "?", a mesma regra de hoje
  para não acordar o gerente.
- Versões: fatia 1 → 1.9.0, fatia 2 → 1.10.0, fatia 3 → 1.11.0, fatia 4 → 2.0.0 (remove ferramenta), fatia 5 → 2.1.0.
- Fatia 4: um PR só é da conversa quando ela o criou (`gh pr create` visto no `PostToolUse`), quando um pedido a ela o
  citou ou quando o `headRefName` dele é a branch dela; só esses dão o motivo "revisar/mergear" e a conclusão.
- Fatia 4: `sessions_ask_manager` aceita uma pergunta aberta por sessão; ela fecha quando o gerente manda `sessions_send`
  para a sessão, quando você escreve direto nela ou depois de 1 h. Vai mesmo com a aba do gerente em foco.
- Fatia 5: "Fechar abas paradas" conta a espera pelo último movimento da conversa (transcript, resposta, Stop ou erro),
  não pelo relógio do rascunho, que reinicia quando o plugin sobe. Fechar por ali grava "encerrada por você", salvo
  quando os fatos dizem que concluiu. Uma aba cujo turno ficou vermelho depois que você abriu o modal não fecha.
- Fatia 5: na árvore, uma aba fechada vai para o grupo "paradas" dobrado; a fechada no meio do turno fica em Sua vez,
  vermelha, com retomar. O aviso de imagens de prova saiu do diagnóstico: a pasta `proof/` é apagada na subida.

## Fatias

Cada fatia é uma task no Wiboor (espaço Maestria), uma branch `feature/TASK#<n>` e um PR.

1. **TASK#96435 Relatórios.** Motor de relatório a partir de eventos, `reports/*.json` + `.md`, rascunho vivo,
   causa da morte por fatos, visão Relatórios no lugar de "terminaram hoje" e do histórico, conversão de
   `links.history`.
   Entregue: PR #44 (sessions 1.9.0).
2. **TASK#96436 Reboot sem mentira e retomada automática.** MaestrIA-rs: causa e hora da morte na aba restaurada e
   resume sem prompt. Plugin: estado verdadeiro da restaurada, retomada em lotes de 4, "continuar?" em um clique.
   Entregue: PR #45 (sessions 1.10.0) e MaestrIA-rs PR #72.
3. **TASK#96437 Estado por fatos e cartão novo.** Rodando/Sua vez com motivo, `gh` e Wiboor, fechamento automático
   quando concluiu, cartão com "você pediu"/"respondeu", critério de 220 px com teste de layout.
   Entregue: PR #46 (sessions 1.11.0).
4. **TASK#96438 Gerente enxuto (2.0.0).** Remove `[sessions]`, `relay`, `sessions_card` e `cardAuto`; adiciona
   `sessions_ask_manager`; `sessions_list` com fatos.
   Entregue: PR #47 (sessions 2.0.0).
5. **TASK#96439 Lateral, limpeza e diagnóstico.** Árvore no modelo novo, limpeza com um critério, doctor sem hooks.
   Entregue: PR #48 (sessions 2.1.0).
