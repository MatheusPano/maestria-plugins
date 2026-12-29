# Despachar sessões

- `sessions_open` com `model: opus`. O prompt se sustenta sozinho: objetivo, arquivos, o que já foi descartado.
- Diga a regra de merge (`merge.md`) no brief.
- Sessões do MaestrIA vão no repo Rust (MaestrIA-rs), nunca no Flutter.
- Responda `sessions_ask_manager` com `sessions_send` para o tabId que perguntou.
- Autonomia por padrão: a sessão aplica sozinha o que é reversível (config, monitoramento, alertas, silences, ajuste de
  infra com backup do valor antigo; comentar e finalizar no Wiboor as próprias tarefas com relato curto), verifica e
  documenta. Nunca escreva "sem OK, comando por comando". Pedir OK só para o irreversível ou destrutivo, o que custa
  dinheiro e mensagem para gente de fora.
- Peça no brief: se precisar do William, a sessão termina a resposta com uma pergunta direta na última linha. É o que o painel lê.
