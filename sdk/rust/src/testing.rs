use std::collections::HashMap;
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{Map, Value, json};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader, WriteHalf};
use tokio::sync::oneshot;
use tokio::task::JoinHandle;

use crate::{HostError, PluginBuilder};

const WAIT: Duration = Duration::from_secs(5);

type Responder = Arc<dyn Fn(&Value) -> Result<Value, HostError> + Send + Sync>;
type Writer = WriteHalf<tokio::io::DuplexStream>;

struct Inner {
    writer: tokio::sync::Mutex<Writer>,
    pending: Mutex<HashMap<i64, oneshot::Sender<Result<Value, HostError>>>>,
    next_id: AtomicI64,
    responders: Mutex<HashMap<String, Responder>>,
    requests: Mutex<Vec<(String, Value)>>,
    run: Mutex<Option<JoinHandle<anyhow::Result<()>>>>,
    violations: Mutex<Vec<String>>,
}

#[derive(Clone)]
pub struct FakeHost {
    inner: Arc<Inner>,
}

impl FakeHost {
    pub fn start(plugin: PluginBuilder) -> FakeHost {
        let (host_side, plugin_side) = tokio::io::duplex(1 << 16);
        let (plugin_read, plugin_write) = tokio::io::split(plugin_side);
        let run = tokio::spawn(plugin.run_on(plugin_read, plugin_write));
        let (host_read, host_write) = tokio::io::split(host_side);
        let fake = FakeHost {
            inner: Arc::new(Inner {
                writer: tokio::sync::Mutex::new(host_write),
                pending: Mutex::new(HashMap::new()),
                next_id: AtomicI64::new(1),
                responders: Mutex::new(HashMap::new()),
                requests: Mutex::new(Vec::new()),
                run: Mutex::new(Some(run)),
                violations: Mutex::new(Vec::new()),
            }),
        };
        let reader = fake.clone();
        tokio::spawn(async move {
            let mut lines = BufReader::new(host_read).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                reader.receive(&line).await;
            }
        });
        fake
    }

    async fn receive(&self, line: &str) {
        let Ok(Value::Object(mut message)) = serde_json::from_str::<Value>(line) else {
            self.inner.violations.lock().unwrap().push(format!(
                "o plugin escreveu uma linha que não é JSON: {line}"
            ));
            return;
        };
        let params = message.remove("params").unwrap_or_else(|| json!({}));
        let id = message.remove("id").filter(|id| !id.is_null());
        if let Some(Value::String(method)) = message.remove("method") {
            self.inner
                .requests
                .lock()
                .unwrap()
                .push((method.clone(), params.clone()));
            let Some(id) = id else { return };
            let responder = self.inner.responders.lock().unwrap().get(&method).cloned();
            let outcome = responder.map_or_else(
                || {
                    Err(HostError::new(
                        HostError::METHOD_NOT_FOUND,
                        format!("FakeHost: nenhum respond() para \"{method}\""),
                    ))
                },
                |r| r(&params),
            );
            let reply = match outcome {
                Ok(result) => json!({"jsonrpc": "2.0", "id": id, "result": result}),
                Err(e) => {
                    json!({"jsonrpc": "2.0", "id": id, "error": {"code": e.code, "message": e.message}})
                }
            };
            self.write(&reply).await;
            return;
        }
        let Some(id) = id.and_then(|id| id.as_i64()) else {
            return;
        };
        let Some(reply) = self.inner.pending.lock().unwrap().remove(&id) else {
            return;
        };
        let outcome = match message.remove("error") {
            Some(error) => Err(HostError::from_wire(&error)),
            None => Ok(message.remove("result").unwrap_or(Value::Null)),
        };
        let _ = reply.send(outcome);
    }

    fn check(&self) {
        if let Some(violation) = self.inner.violations.lock().unwrap().first() {
            panic!("{violation}");
        }
    }

    async fn write(&self, message: &Value) {
        self.send_raw(&message.to_string()).await;
    }

    pub async fn send_raw(&self, line: &str) {
        let mut writer = self.inner.writer.lock().await;
        writer
            .write_all(line.as_bytes())
            .await
            .expect("o plugin fechou a entrada");
        writer
            .write_all(b"\n")
            .await
            .expect("o plugin fechou a entrada");
        writer.flush().await.expect("o plugin fechou a entrada");
    }

    pub async fn request(&self, method: &str, params: Value) -> Result<Value, HostError> {
        let id = self.inner.next_id.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = oneshot::channel();
        self.inner.pending.lock().unwrap().insert(id, tx);
        self.write(&json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params}))
            .await;
        let outcome = tokio::time::timeout(WAIT, rx).await;
        self.check();
        outcome
            .unwrap_or_else(|_| panic!("\"{method}\" ficou sem resposta do plugin"))
            .expect("o plugin parou sem responder")
    }

    pub async fn notify(&self, method: &str, params: Value) {
        self.write(&json!({"jsonrpc": "2.0", "method": method, "params": params}))
            .await;
    }

    pub async fn initialize(&self, capabilities: &[(&str, i64)]) -> Result<Value, HostError> {
        let mut params = Map::new();
        params.insert("apiVersion".into(), json!(1));
        for (name, version) in capabilities {
            params.insert((*name).into(), json!(version));
        }
        params.insert("pluginId".into(), json!("maestria.test"));
        params.insert("pluginDir".into(), json!("/tmp/maestria.test"));
        params.insert("dataDir".into(), json!("/tmp/maestria.test-data"));
        params.insert("permissions".into(), json!([]));
        params.insert("settings".into(), json!({}));
        self.request("initialize", Value::Object(params)).await
    }

    pub async fn invoke_command(&self, id: &str, args: Option<Value>) -> Result<Value, HostError> {
        let context = json!({
            "cwd": "/tmp/projeto",
            "folder": "/tmp/projeto",
            "sessionId": "",
            "title": "",
            "pluginDir": "/tmp/maestria.test",
            "tabId": "tab1",
        });
        let mut params = Map::new();
        params.insert("command".into(), json!(id));
        if let Some(args) = args {
            params.insert("args".into(), args);
        }
        params.insert("context".into(), context);
        self.request("command.invoke", Value::Object(params)).await
    }

    pub async fn call_tool(&self, name: &str, args: Value, tab_id: Option<&str>) -> Value {
        let params = json!({"tool": name, "args": args, "tabId": tab_id, "cwd": null});
        self.request("tool.call", params)
            .await
            .unwrap_or_else(|e| panic!("tool.call {name} respondeu erro: {e}"))
    }

    pub async fn event(&self, kind: &str, data: Value) {
        let mut params = data.as_object().cloned().unwrap_or_default();
        params.insert("type".into(), json!(kind));
        self.notify("event", Value::Object(params)).await;
    }

    pub async fn view_action(&self, view_id: &str, action: &str, values: Value) {
        self.notify(
            "view.action",
            json!({"viewId": view_id, "action": action, "values": values}),
        )
        .await;
    }

    pub async fn settings_changed(&self, settings: Value) {
        self.notify("settings.changed", json!({"settings": settings}))
            .await;
    }

    pub fn respond<F>(&self, method: &str, f: F)
    where
        F: Fn(&Value) -> Result<Value, HostError> + Send + Sync + 'static,
    {
        self.inner
            .responders
            .lock()
            .unwrap()
            .insert(method.to_owned(), Arc::new(f));
    }

    pub fn requests(&self) -> Vec<(String, Value)> {
        self.inner.requests.lock().unwrap().clone()
    }

    pub fn logs(&self) -> Vec<String> {
        self.requests()
            .into_iter()
            .filter(|(method, _)| method == "log")
            .filter_map(|(_, p)| p.get("message").and_then(Value::as_str).map(str::to_owned))
            .collect()
    }

    pub async fn wait_for(&self, method: &str) -> Value {
        let found = tokio::time::timeout(WAIT, async {
            loop {
                self.check();
                if let Some((_, params)) = self.requests().into_iter().find(|(m, _)| m == method) {
                    return params;
                }
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        });
        found
            .await
            .unwrap_or_else(|_| panic!("o plugin não pediu \"{method}\""))
    }

    pub async fn shutdown(&self) -> anyhow::Result<()> {
        self.check();
        self.write(&json!({"jsonrpc": "2.0", "method": "shutdown"}))
            .await;
        let run = self
            .inner
            .run
            .lock()
            .unwrap()
            .take()
            .expect("shutdown chamado duas vezes");
        tokio::time::timeout(WAIT, run)
            .await
            .map_err(|_| anyhow::anyhow!("o plugin não encerrou depois do shutdown"))?
            .map_err(|e| anyhow::anyhow!("o plugin entrou em pânico: {e}"))?
    }
}
