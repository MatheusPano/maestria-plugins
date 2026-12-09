mod events;
mod host;
mod rpc;
#[cfg(feature = "testing")]
pub mod testing;
mod types;

use std::future::Future;
use std::sync::Arc;

use tokio::io::{AsyncRead, AsyncWrite};

pub use events::Event;
pub use host::Host;
pub use serde_json::Value;
pub use types::{
    AppAction, Badge, CommandCtx, Cursor, Dir, Edge, HostError, How, InitInfo, OpenClaude,
    OpenShell, PickItem, ScreenInfo, Session, StripItem, TermText, ToolCall, ToolResult,
    ViewAction,
};

use rpc::Handlers;

pub fn plugin() -> PluginBuilder {
    PluginBuilder::default()
}

#[derive(Default, Clone)]
pub struct PluginBuilder {
    handlers: Handlers,
}

impl PluginBuilder {
    pub fn on_initialize<F, Fut>(mut self, f: F) -> Self
    where
        F: Fn(InitInfo) -> Fut + Send + Sync + 'static,
        Fut: Future<Output = ()> + Send + 'static,
    {
        self.handlers.initialize = Some(Arc::new(move |info| Box::pin(f(info))));
        self
    }

    pub fn on_ready<F, Fut>(mut self, f: F) -> Self
    where
        F: Fn(Host) -> Fut + Send + Sync + 'static,
        Fut: Future<Output = ()> + Send + 'static,
    {
        self.handlers.ready = Some(Arc::new(move |host| Box::pin(f(host))));
        self
    }

    pub fn on_command<F, Fut>(mut self, id: impl Into<String>, f: F) -> Self
    where
        F: Fn(Host, CommandCtx) -> Fut + Send + Sync + 'static,
        Fut: Future<Output = anyhow::Result<()>> + Send + 'static,
    {
        self.handlers
            .commands
            .insert(id.into(), Arc::new(move |host, ctx| Box::pin(f(host, ctx))));
        self
    }

    pub fn on_tool<F, Fut>(mut self, name: impl Into<String>, f: F) -> Self
    where
        F: Fn(Host, ToolCall) -> Fut + Send + Sync + 'static,
        Fut: Future<Output = anyhow::Result<ToolResult>> + Send + 'static,
    {
        self.handlers.tools.insert(
            name.into(),
            Arc::new(move |host, call| Box::pin(f(host, call))),
        );
        self
    }

    pub fn on_event<F, Fut>(mut self, f: F) -> Self
    where
        F: Fn(Host, Event) -> Fut + Send + Sync + 'static,
        Fut: Future<Output = ()> + Send + 'static,
    {
        self.handlers.event = Some(Arc::new(move |host, event| Box::pin(f(host, event))));
        self
    }

    pub fn on_view_action<F, Fut>(mut self, f: F) -> Self
    where
        F: Fn(Host, ViewAction) -> Fut + Send + Sync + 'static,
        Fut: Future<Output = ()> + Send + 'static,
    {
        self.handlers.view_action = Some(Arc::new(move |host, action| Box::pin(f(host, action))));
        self
    }

    pub fn on_settings_changed<F, Fut>(mut self, f: F) -> Self
    where
        F: Fn(Host, Value) -> Fut + Send + Sync + 'static,
        Fut: Future<Output = ()> + Send + 'static,
    {
        self.handlers.settings_changed =
            Some(Arc::new(move |host, settings| Box::pin(f(host, settings))));
        self
    }

    pub async fn run(self) -> anyhow::Result<()> {
        rpc::serve(self.handlers, rpc::read_stdin(), tokio::io::stdout()).await
    }

    pub async fn run_on<R, W>(self, reader: R, writer: W) -> anyhow::Result<()>
    where
        R: AsyncRead + Unpin + Send + 'static,
        W: AsyncWrite + Unpin + Send + 'static,
    {
        let (lines, reading) = rpc::read_lines(reader);
        let out = rpc::serve(self.handlers, lines, writer).await;
        reading.abort();
        out
    }
}
