# ADR-0010: o lembrete de registrar pedido é um hook command no settings do Claude Code

status: accepted (10/12/2026)

Os hooks que o MaestrIA-rs injeta (`--settings`) são do tipo `http` e a resposta é do MaestrIA, não do plugin: o plugin só
os observa e não consegue pôr texto no contexto. O Claude Code soma os hooks de todas as fontes de settings, e a saída de
um hook `command` no `UserPromptSubmit` entra no contexto do turno. Por isso o plugin instala, na subida, um hook
`command` no `UserPromptSubmit` do `settings.json` do usuário (`~/.claude/settings.json`, ou `CLAUDE_CONFIG_DIR`), marcado
com `maestria.sessions:pedidos`: ele só imprime o lembrete (~30 tokens) quando `MAESTRIA_APP_ID` existe, ou seja, numa aba
da Maestria. A instalação é idempotente, reescreve só a própria entrada e não toca num settings que não seja JSON.
Alternativas descartadas: mudar o MaestrIA-rs para devolver texto dos plugins no hook http (o MaestrIA-rs não muda,
ADR-0004); hook no `.claude/settings.json` de cada projeto (não cobre as sessões fora deles).
