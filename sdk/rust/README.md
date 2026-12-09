# maestria-plugin

SDK para escrever plugins da Maestria em Rust. O plugin é um processo que fala JSON-RPC 2.0
com a Maestria, uma mensagem JSON por linha no stdin/stdout — o mesmo protocolo do
`maestria.js`. O SDK cuida do protocolo: você registra handlers e chama métodos tipados do host.

Nunca escreva no stdout por conta própria (`println!`): é o canal do protocolo. Use
`host.log(...)` ou `eprintln!`, que vão para o log do plugin.

## Dependência

```toml
[dependencies]
maestria-plugin = { git = "https://github.com/MatheusPano/maestria-plugins" }
tokio = { version = "1", features = ["rt", "macros"] }
anyhow = "1"
serde_json = "1"

[dev-dependencies]
maestria-plugin = { git = "https://github.com/MatheusPano/maestria-plugins", features = ["testing"] }
```

## Exemplo

[`examples/hello.rs`](examples/hello.rs): um comando que mostra um banner.

```rust
use maestria_plugin::plugin;

#[tokio::main(flavor = "current_thread")]
async fn main() -> anyhow::Result<()> {
    plugin()
        .on_command("hello", |host, ctx| async move {
            host.show_banner(&format!("Olá do Rust! Você está em {}", ctx.cwd), false).await?;
            Ok(())
        })
        .run()
        .await
}
```

No manifesto, `main` aponta para o binário de cada plataforma:

```json
"main": {
  "linux-x64": ["bin/linux-x64/hello"],
  "darwin-arm64": ["bin/darwin-arm64/hello"],
  "windows-x64": ["bin/windows-x64/hello.exe"]
}
```

## O que o SDK faz

| handler | recebe |
|---|---|
| `on_initialize(\|InitInfo\|)` | versão da API, capabilities, `pluginDir`, `dataDir`, permissões, configurações |
| `on_ready(\|Host\|)` | roda logo depois de responder o `initialize` — lugar de preparar telas, faixa, lateral |
| `on_command(id, \|Host, CommandCtx\|)` | `command.invoke`, com `args` do atalho e o contexto da aba |
| `on_tool(name, \|Host, ToolCall\|)` | `tool.call`; devolve `ToolResult::text/json/error`; um `Err` vira `isError: true` |
| `on_event(\|Host, Event\|)` | `event`, já como enum; tipos desconhecidos chegam como `Event::Other` |
| `on_view_action(\|Host, ViewAction\|)` | `view.action` (cliques em views, lateral, faixa) |
| `on_settings_changed(\|Host, Value\|)` | `settings.changed` |

Pedidos e `view.action` rodam cada um numa tarefa própria: um handler lento não trava os outros.
Eventos e `settings.changed` chegam em ordem, um de cada vez. `shutdown` encerra o `run` com `Ok`.
Uma linha que não é JSON vai para o log e é ignorada.

`Host` tem `request(method, params)`, `notify`, `log`, `capability(name)` (0 quando a Maestria
não tem) e um método tipado por método do protocolo — `sessions_list`, `screen_create`,
`screen_enter`, `layout_get`, `pane_place`, `strip_set`, `terminal_read`, `app_run`,
`tab_close`, `folders_add`… Os nomes, parâmetros e retornos são os da spec do protocolo:
`maestria-rs/docs/spec/04-plugins.md` (§2.3 host → plugin, §2.4 plugin → host, §2.6 eventos).
Os métodos de telas, layout, terminal e controle do app precisam das permissões `layout`,
`terminal.read` e `app.control` no manifesto e de uma Maestria que os tenha: confira com
`host.capability("screens")`, `"layout"`, `"terminalRead"`, `"appControl"`.

Erros do host chegam como `HostError { code, message }`.

## Testes

Com a feature `testing`, `maestria_plugin::testing::FakeHost` sobe o plugin em memória:

```rust
let fake = FakeHost::start(meu_plugin());
fake.respond("sessions.list", |_| Ok(serde_json::json!([])));
fake.initialize(&[("screens", 1), ("layout", 1)]).await?;
fake.invoke_command("goto", Some(serde_json::json!({"n": 3}))).await?;
assert_eq!(fake.requests()[0].0, "sessions.list");
fake.shutdown().await?;
```
