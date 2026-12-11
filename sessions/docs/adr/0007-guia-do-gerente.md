# ADR-0007: guia do gerente é um índice injetado e sempre atualizado

status: accepted (10/12/2026)

`sessions/guide/INDEX.md` aponta para arquivos pequenos, como um CLAUDE.md. O plugin entrega só o índice, com o caminho
absoluto de cada arquivo, a todo gerente: no prompt inicial do comando `gerente`, no resultado do primeiro `sessions_open`
de quem vira gerente (de novo depois de um `/clear`), e num hook `command` de `SessionStart` (`resume|compact`, instalado como o lembrete da ADR-0010)
quando a conversa de um gerente é retomada ou compactada.
O gerente o atualiza sozinho, sem confirmação do William, abrindo um PR só com a mudança do guia e fazendo o merge na hora
(`gh pr create` e `gh pr merge`), porque push direto na main é bloqueado. O PR sobe a versão de patch do plugin: a
release só publica versão sem tag, e o gerente lê o guia da cópia instalada.
