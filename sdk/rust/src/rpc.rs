use std::collections::HashMap;
use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;

use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncWrite, AsyncWriteExt, BufReader};
use tokio::sync::mpsc;

use crate::events::Event;
use crate::host::{Host, Out};
use crate::types::{CommandCtx, HostError, InitInfo, ToolCall, ToolResult, ViewAction};

pub(crate) type BoxFuture<T> = Pin<Box<dyn Future<Output = T> + Send>>;
pub(crate) type InitHandler = Arc<dyn Fn(InitInfo) -> BoxFuture<()> + Send + Sync>;
pub(crate) type ReadyHandler = Arc<dyn Fn(Host) -> BoxFuture<()> + Send + Sync>;
pub(crate) type CommandHandler =
    Arc<dyn Fn(Host, CommandCtx) -> BoxFuture<anyhow::Result<()>> + Send + Sync>;
pub(crate) type ToolHandler =
    Arc<dyn Fn(Host, ToolCall) -> BoxFuture<anyhow::Result<ToolResult>> + Send + Sync>;
pub(crate) type EventHandler = Arc<dyn Fn(Host, Event) -> BoxFuture<()> + Send + Sync>;
pub(crate) type ViewActionHandler = Arc<dyn Fn(Host, ViewAction) -> BoxFuture<()> + Send + Sync>;
pub(crate) type SettingsHandler = Arc<dyn Fn(Host, Value) -> BoxFuture<()> + Send + Sync>;

#[derive(Default, Clone)]
pub(crate) struct Handlers {
    pub initialize: Option<InitHandler>,
    pub ready: Option<ReadyHandler>,
    pub commands: HashMap<String, CommandHandler>,
    pub tools: HashMap<String, ToolHandler>,
    pub event: Option<EventHandler>,
    pub view_action: Option<ViewActionHandler>,
    pub settings_changed: Option<SettingsHandler>,
}

enum Ordered {
    Event(Event),
    Settings(Value),
}

const MAX_LOGGED_LINE: usize = 200;

fn shorten(line: &str) -> String {
    match line.char_indices().nth(MAX_LOGGED_LINE) {
        Some((at, _)) => format!("{}…", &line[..at]),
        None => line.to_owned(),
    }
}

fn error_reply(id: Value, error: HostError) -> Value {
    json!({"jsonrpc": "2.0", "id": id, "error": {"code": error.code, "message": error.message}})
}

async fn guarded<T: Send + 'static>(future: BoxFuture<T>) -> Result<T, HostError> {
    tokio::spawn(future).await.map_err(|e| {
        HostError::new(
            HostError::INTERNAL,
            format!("o plugin entrou em pânico: {e}"),
        )
    })
}

const DRAIN_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(10);

pub(crate) async fn serve<W>(
    handlers: Handlers,
    mut lines: mpsc::Receiver<String>,
    writer: W,
) -> anyhow::Result<()>
where
    W: AsyncWrite + Unpin + Send + 'static,
{
    let (out_tx, out_rx) = mpsc::unbounded_channel();
    let writing = tokio::spawn(write_lines(out_rx, writer));
    let host = Host::new(out_tx);
    let handlers = Arc::new(handlers);
    let mut requests = tokio::task::JoinSet::new();
    let (ordered_tx, ordered_rx) = mpsc::unbounded_channel();
    tokio::spawn(deliver_in_order(handlers.clone(), host.clone(), ordered_rx));

    while let Some(line) = lines.recv().await {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let Ok(Value::Object(mut message)) = serde_json::from_str::<Value>(line) else {
            host.log(format!(
                "ignorei uma linha que não é JSON: {}",
                shorten(line)
            ));
            continue;
        };
        let params = message.remove("params").unwrap_or(Value::Null);
        let id = message.remove("id").filter(|id| !id.is_null());
        let method = match message.remove("method") {
            Some(Value::String(method)) => Some(method),
            _ => None,
        };
        match (method, id) {
            (Some(method), Some(id)) => {
                while requests.try_join_next().is_some() {}
                requests.spawn(answer(handlers.clone(), host.clone(), method, id, params));
            }
            (Some(method), None) if method == "shutdown" => break,
            (Some(method), None) => match method.as_str() {
                "event" => {
                    let _ = ordered_tx.send(Ordered::Event(Event::from_params(&params)));
                }
                "settings.changed" => {
                    let settings = params.get("settings").cloned().unwrap_or_else(|| json!({}));
                    let _ = ordered_tx.send(Ordered::Settings(settings));
                }
                "view.action" => view_action(&handlers, &host, &params),
                _ => {}
            },
            (None, Some(Value::String(id))) => {
                let outcome = match message.remove("error") {
                    Some(error) => Err(HostError::from_wire(&error)),
                    None => Ok(message.remove("result").unwrap_or(Value::Null)),
                };
                host.resolve(&id, outcome);
            }
            (None, _) => {}
        }
    }

    host.fail_pending();
    let _ = tokio::time::timeout(DRAIN_TIMEOUT, async {
        while requests.join_next().await.is_some() {}
    })
    .await;
    host.close();
    let _ = writing.await;
    Ok(())
}

fn view_action(handlers: &Handlers, host: &Host, params: &Value) {
    let Some(handler) = handlers.view_action.clone() else {
        return;
    };
    let future = handler(host.clone(), ViewAction::from_params(params));
    let host = host.clone();
    tokio::spawn(async move {
        if let Err(e) = guarded(future).await {
            host.log(format!("view.action: {e}"));
        }
    });
}

async fn write_lines<W: AsyncWrite + Unpin>(
    mut lines: mpsc::UnboundedReceiver<Out>,
    mut writer: W,
) {
    while let Some(Out::Line(line)) = lines.recv().await {
        let written = async {
            writer.write_all(line.as_bytes()).await?;
            writer.write_all(b"\n").await?;
            writer.flush().await
        };
        if written.await.is_err() {
            return;
        }
    }
}

async fn deliver_in_order(
    handlers: Arc<Handlers>,
    host: Host,
    mut queue: mpsc::UnboundedReceiver<Ordered>,
) {
    while let Some(item) = queue.recv().await {
        let (what, future) = match item {
            Ordered::Event(event) => match handlers.event.clone() {
                Some(handler) => (
                    format!("evento {}", event.kind()),
                    handler(host.clone(), event),
                ),
                None => continue,
            },
            Ordered::Settings(settings) => match handlers.settings_changed.clone() {
                Some(handler) => (
                    "settings.changed".to_owned(),
                    handler(host.clone(), settings),
                ),
                None => continue,
            },
        };
        if let Err(e) = guarded(future).await {
            host.log(format!("{what}: {e}"));
        }
    }
}

async fn answer(handlers: Arc<Handlers>, host: Host, method: String, id: Value, params: Value) {
    let outcome = run_request(&handlers, &host, &method, params).await;
    let initialized = method == "initialize" && outcome.is_ok();
    host.send(match outcome {
        Ok(result) => json!({"jsonrpc": "2.0", "id": id, "result": result}),
        Err(error) => error_reply(id, error),
    });
    if let (true, Some(handler)) = (initialized, handlers.ready.clone()) {
        if let Err(e) = guarded(handler(host.clone())).await {
            host.log(format!("on_ready: {e}"));
        }
    }
}

async fn run_request(
    handlers: &Handlers,
    host: &Host,
    method: &str,
    params: Value,
) -> Result<Value, HostError> {
    match method {
        "initialize" => {
            let info = InitInfo::from_params(&params);
            host.set_capabilities(info.capabilities.clone());
            if let Some(handler) = handlers.initialize.clone() {
                guarded(handler(info)).await?;
            }
            Ok(json!({}))
        }
        "command.invoke" => {
            let ctx = CommandCtx::from_params(&params);
            let Some(handler) = handlers.commands.get(&ctx.command).cloned() else {
                return Err(HostError::new(
                    HostError::INVALID_PARAMS,
                    format!("o plugin não tem o comando \"{}\"", ctx.command),
                ));
            };
            match guarded(handler(host.clone(), ctx)).await? {
                Ok(()) => Ok(Value::Null),
                Err(e) => Err(HostError::new(HostError::INTERNAL, format!("{e:#}"))),
            }
        }
        "tool.call" => {
            let call = ToolCall::from_params(&params);
            let result = match handlers.tools.get(&call.tool).cloned() {
                None => {
                    ToolResult::error(format!("o plugin não tem a ferramenta \"{}\"", call.tool))
                }
                Some(handler) => match guarded(handler(host.clone(), call)).await {
                    Ok(Ok(result)) => result,
                    Ok(Err(e)) => ToolResult::error(format!("{e:#}")),
                    Err(e) => ToolResult::error(e.message),
                },
            };
            Ok(result.to_value())
        }
        _ => Err(HostError::new(
            HostError::METHOD_NOT_FOUND,
            format!("método desconhecido: {method}"),
        )),
    }
}

pub(crate) fn read_lines<R>(reader: R) -> (mpsc::Receiver<String>, tokio::task::JoinHandle<()>)
where
    R: AsyncRead + Unpin + Send + 'static,
{
    let (tx, rx) = mpsc::channel(64);
    let reading = tokio::spawn(async move {
        let mut lines = BufReader::new(reader).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            if tx.send(line).await.is_err() {
                return;
            }
        }
    });
    (rx, reading)
}

pub(crate) fn read_stdin() -> mpsc::Receiver<String> {
    let (tx, rx) = mpsc::channel(64);
    std::thread::spawn(move || {
        for line in std::io::stdin().lines() {
            let Ok(line) = line else { return };
            if tx.blocking_send(line).is_err() {
                return;
            }
        }
    });
    rx
}
