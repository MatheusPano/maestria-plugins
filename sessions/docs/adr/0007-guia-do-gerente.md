# ADR-0007: guia do gerente é um índice injetado e sempre atualizado

status: accepted (10/12/2026)

`sessions/guide/INDEX.md` aponta para arquivos pequenos, como um CLAUDE.md. O plugin o entrega a todo gerente.
O gerente o atualiza sozinho, sem confirmação do William, abrindo um PR só com a mudança do guia e fazendo o merge na hora (`gh pr create` e `gh pr merge`).
