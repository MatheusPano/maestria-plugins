use maestria_plugin::plugin;

#[tokio::main(flavor = "current_thread")]
async fn main() -> anyhow::Result<()> {
    plugin()
        .on_command("hello", |host, ctx| async move {
            host.show_banner(&format!("Olá do Rust! Você está em {}", ctx.cwd), false)
                .await?;
            Ok(())
        })
        .run()
        .await
}
