# ADR-0011: o feito por modelo é um `claude -p` no Haiku

status: accepted (11/12/2026)

O host não dá ao plugin uma API de modelo. Os outros plugins da suíte (`git`, `escritorio`, `relatorio-do-dia`, `wiboor`)
já chamam o `claude -p`, que usa o login do Claude Code do usuário, sem chave de API própria. O `lib/pedido-judge.js` faz o
mesmo: `claude -p --model haiku --tools '' --strict-mcp-config --setting-sources '' --no-session-persistence --output-format json`,
com o prompt pelo stdin. Sem ferramentas, sem MCP, sem os hooks do `settings.json` e sem gravar a conversa.

Roda no `Stop` de uma sessão ligada a pedido aberto, quando nenhum fato (task finalizada, PRs mergeados) o fecha. O modelo
lê o pedido e a última resposta (até 4.000 caracteres) e devolve `done`, `needs_you` ou `doing`, com a frase citada. Se a
frase não está na resposta, um `done` ou um `needs_you` vira `doing`. Se o modelo falha, ou a sessão volta a trabalhar
enquanto ele decide, o pedido fica como está. O feito por modelo não fecha a task do Wiboor: só um fato ou o William a
fecham, porque o modelo pode errar.

Custo medido em 11/12/2026 (Claude Code 2.1.345, `claude-haiku-5-5`): uma decisão custa cerca de US$ 0,0007
(`total_cost_usd` do JSON), com ~3,3 mil tokens de cache criado, ~40 de saída e cerca de 1 s de modelo. No plano de
assinatura isso desconta do limite de uso, não da fatura. São uma chamada por turno encerrado de cada sessão com pedido
aberto, ou seja, centavos por dia.

Alternativa descartada: heurística sobre o texto. Ela só é usada para `needs_you`, que já vem dos fatos de "Sua vez"
(`needsYouOf` em `lib/state.js`). Para `done`, ela erraria sem ter frase para citar.
