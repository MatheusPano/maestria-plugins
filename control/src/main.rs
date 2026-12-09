#[tokio::main(flavor = "current_thread")]
async fn main() -> anyhow::Result<()> {
    control::build().run().await
}
