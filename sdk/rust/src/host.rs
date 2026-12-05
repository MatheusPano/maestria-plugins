use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, RwLock};

use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::{Map, Value, json};
use tokio::sync::{mpsc, oneshot};

use crate::types::{
    AppAction, Dir, Edge, HostError, How, OpenClaude, OpenShell, PickItem, ScreenInfo, Session,
    StripItem, TermText,
};

type Reply = oneshot::Sender<Result<Value, HostError>>;

pub(crate) enum Out {
    Line(String),
    Close,
}

struct Inner {
    out: mpsc::UnboundedSender<Out>,
    pending: Mutex<Option<HashMap<String, Reply>>>,
    next_id: AtomicU64,
    capabilities: RwLock<HashMap<String, i64>>,
}

#[derive(Clone)]
pub struct Host {
    inner: Arc<Inner>,
}

struct Params(Map<String, Value>);

impl Params {
    fn new() -> Self {
        Params(Map::new())
    }

    fn with(mut self, key: &str, value: impl Into<Value>) -> Self {
        self.0.insert(key.into(), value.into());
        self
    }

    fn maybe(self, key: &str, value: Option<impl Into<Value>>) -> Self {
        match value {
            Some(v) => self.with(key, v),
            None => self,
        }
    }

    fn done(self) -> Value {
        Value::Object(self.0)
    }
}

fn to_value<T: Serialize>(value: T) -> Value {
    serde_json::to_value(value).unwrap_or(Value::Null)
}

fn field(value: Value, key: &str) -> Value {
    match value {
        Value::Object(mut m) => m.remove(key).unwrap_or(Value::Null),
        _ => Value::Null,
    }
}

fn decode<T: DeserializeOwned>(method: &str, value: Value) -> Result<T, HostError> {
    serde_json::from_value(value).map_err(|e| {
        HostError::new(
            HostError::INTERNAL,
            format!("resposta inesperada de {method}: {e}"),
        )
    })
}

impl Host {
    pub(crate) fn new(out: mpsc::UnboundedSender<Out>) -> Self {
        Host {
            inner: Arc::new(Inner {
                out,
                pending: Mutex::new(Some(HashMap::new())),
                next_id: AtomicU64::new(1),
                capabilities: RwLock::new(HashMap::new()),
            }),
        }
    }

    pub(crate) fn send(&self, message: Value) {
        let _ = self.inner.out.send(Out::Line(message.to_string()));
    }

    pub(crate) fn set_capabilities(&self, capabilities: HashMap<String, i64>) {
        *self
            .inner
            .capabilities
            .write()
            .unwrap_or_else(|e| e.into_inner()) = capabilities;
    }

    pub(crate) fn resolve(&self, id: &str, outcome: Result<Value, HostError>) {
        let waiting = self
            .inner
            .pending
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .as_mut()
            .and_then(|p| p.remove(id));
        if let Some(reply) = waiting {
            let _ = reply.send(outcome);
        }
    }

    pub(crate) fn fail_pending(&self) {
        let pending = self
            .inner
            .pending
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .take();
        for (_, reply) in pending.into_iter().flatten() {
            let _ = reply.send(Err(HostError::closed()));
        }
    }

    pub(crate) fn close(&self) {
        self.fail_pending();
        let _ = self.inner.out.send(Out::Close);
    }

    pub async fn request(&self, method: &str, params: Value) -> Result<Value, HostError> {
        let id = format!("r{}", self.inner.next_id.fetch_add(1, Ordering::Relaxed));
        let (tx, rx) = oneshot::channel();
        {
            let mut pending = self.inner.pending.lock().unwrap_or_else(|e| e.into_inner());
            let Some(pending) = pending.as_mut() else {
                return Err(HostError::closed());
            };
            pending.insert(id.clone(), tx);
        }
        self.send(json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params}));
        rx.await.unwrap_or_else(|_| Err(HostError::closed()))
    }

    pub async fn call<T: DeserializeOwned>(
        &self,
        method: &str,
        params: Value,
    ) -> Result<T, HostError> {
        decode(method, self.request(method, params).await?)
    }

    async fn unit(&self, method: &str, params: Value) -> Result<(), HostError> {
        self.request(method, params).await.map(|_| ())
    }

    async fn tab_id(&self, method: &str, params: Value) -> Result<String, HostError> {
        decode(method, field(self.request(method, params).await?, "tabId"))
    }

    pub fn notify(&self, method: &str, params: Value) {
        self.send(json!({"jsonrpc": "2.0", "method": method, "params": params}));
    }

    pub fn log(&self, message: impl Into<String>) {
        self.notify("log", json!({"message": message.into()}));
    }

    pub fn capability(&self, name: &str) -> i64 {
        self.inner
            .capabilities
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .get(name)
            .copied()
            .unwrap_or(0)
    }

    pub async fn show_banner(&self, text: &str, sticky: bool) -> Result<(), HostError> {
        self.unit("window.showBanner", json!({"text": text, "sticky": sticky}))
            .await
    }

    pub async fn window_notify(&self, title: Option<&str>, body: &str) -> Result<(), HostError> {
        self.unit(
            "window.notify",
            Params::new()
                .maybe("title", title)
                .with("body", body)
                .done(),
        )
        .await
    }

    pub async fn open_url(&self, url: &str) -> Result<(), HostError> {
        self.unit("window.openUrl", json!({"url": url})).await
    }

    pub async fn window_pick(
        &self,
        title: Option<&str>,
        placeholder: Option<&str>,
        items: &[PickItem],
    ) -> Result<Option<String>, HostError> {
        let params = Params::new()
            .maybe("title", title)
            .maybe("placeholder", placeholder)
            .with("items", to_value(items));
        self.call("window.pick", params.done()).await
    }

    pub async fn window_input(&self, params: Value) -> Result<Option<String>, HostError> {
        self.call("window.input", params).await
    }

    pub async fn window_form(&self, params: Value) -> Result<Value, HostError> {
        self.request("window.form", params).await
    }

    pub async fn settings_get(&self) -> Result<Value, HostError> {
        self.request("settings.get", json!({})).await
    }

    pub async fn clipboard_write(&self, text: &str) -> Result<(), HostError> {
        self.unit("clipboard.write", json!({"text": text})).await
    }

    pub async fn sessions_list(&self) -> Result<Vec<Session>, HostError> {
        self.call("sessions.list", json!({})).await
    }

    pub async fn sessions_focused(&self) -> Result<Option<Session>, HostError> {
        self.call("sessions.focused", json!({})).await
    }

    pub async fn session_focus(&self, tab_id: Option<&str>) -> Result<(), HostError> {
        self.unit("session.focus", Params::new().maybe("tabId", tab_id).done())
            .await
    }

    pub async fn folders_list(&self) -> Result<Value, HostError> {
        self.request("folders.list", json!({})).await
    }

    pub async fn features_or_hotfixes_list(&self) -> Result<Value, HostError> {
        self.request("featuresOrHotfixes.list", json!({})).await
    }

    pub async fn workspaces_list(&self) -> Result<Value, HostError> {
        self.request("workspaces.list", json!({})).await
    }

    pub async fn chats_list(&self, day: &str) -> Result<Value, HostError> {
        self.request("chats.list", json!({"day": day})).await
    }

    pub async fn editor_open(&self, path: &str, line: Option<u32>) -> Result<(), HostError> {
        self.unit(
            "editor.open",
            Params::new().with("path", path).maybe("line", line).done(),
        )
        .await
    }

    pub async fn command_busy(&self, command: &str, busy: bool) -> Result<(), HostError> {
        self.unit("command.busy", json!({"command": command, "busy": busy}))
            .await
    }

    pub async fn terminal_send_text(
        &self,
        tab_id: Option<&str>,
        text: &str,
        submit: bool,
    ) -> Result<(), HostError> {
        let params = Params::new()
            .with("text", text)
            .with("submit", submit)
            .maybe("tabId", tab_id);
        self.unit("terminal.sendText", params.done()).await
    }

    pub async fn terminal_send_keys(
        &self,
        tab_id: Option<&str>,
        keys: Value,
    ) -> Result<(), HostError> {
        self.unit(
            "terminal.sendKeys",
            Params::new()
                .maybe("tabId", tab_id)
                .with("keys", keys)
                .done(),
        )
        .await
    }

    pub async fn terminal_paste_clipboard(&self, tab_id: Option<&str>) -> Result<(), HostError> {
        self.unit(
            "terminal.pasteClipboard",
            Params::new().maybe("tabId", tab_id).done(),
        )
        .await
    }

    pub async fn terminal_read(
        &self,
        tab_id: Option<&str>,
        scrollback: u32,
    ) -> Result<TermText, HostError> {
        let params = Params::new()
            .maybe("tabId", tab_id)
            .with("scrollback", scrollback);
        self.call("terminal.read", params.done()).await
    }

    pub async fn open_claude(&self, options: OpenClaude) -> Result<String, HostError> {
        self.tab_id("session.openClaude", to_value(options)).await
    }

    pub async fn open_shell(&self, options: OpenShell) -> Result<String, HostError> {
        self.tab_id("session.openShell", to_value(options)).await
    }

    pub async fn session_rename(&self, tab_id: &str, title: &str) -> Result<String, HostError> {
        let out = self
            .request("session.rename", json!({"tabId": tab_id, "title": title}))
            .await?;
        decode("session.rename", field(out, "title"))
    }

    pub async fn session_tint(&self, tab_id: &str, tint: Option<&str>) -> Result<(), HostError> {
        self.unit("session.tint", json!({"tabId": tab_id, "tint": tint}))
            .await
    }

    pub async fn session_wake(&self, tab_id: &str) -> Result<bool, HostError> {
        let out = self
            .request("session.wake", json!({"tabId": tab_id}))
            .await?;
        Ok(field(out, "woke").as_bool().unwrap_or(false))
    }

    pub async fn session_hibernate(&self, tab_id: &str) -> Result<bool, HostError> {
        let out = self
            .request("session.hibernate", json!({"tabId": tab_id}))
            .await?;
        Ok(field(out, "hibernated").as_bool().unwrap_or(false))
    }

    pub async fn session_portrait(
        &self,
        tab_id: &str,
        image: Option<Value>,
    ) -> Result<(), HostError> {
        self.unit("session.portrait", json!({"tabId": tab_id, "image": image}))
            .await
    }

    pub async fn session_close(&self, tab_id: &str) -> Result<(), HostError> {
        self.unit("session.close", json!({"tabId": tab_id})).await
    }

    pub async fn suggestion_created(&self, params: Value) -> Result<Value, HostError> {
        self.request("suggestion.created", params).await
    }

    pub async fn open_markdown(
        &self,
        markdown: &str,
        title: Option<&str>,
    ) -> Result<String, HostError> {
        let params = Params::new()
            .with("markdown", markdown)
            .maybe("title", title);
        self.tab_id("pane.openMarkdown", params.done()).await
    }

    pub async fn view_open(&self, params: Value) -> Result<String, HostError> {
        self.tab_id("view.open", params).await
    }

    pub async fn view_update(&self, params: Value) -> Result<bool, HostError> {
        Ok(field(self.request("view.update", params).await?, "open")
            .as_bool()
            .unwrap_or(false))
    }

    pub async fn view_append_lines(
        &self,
        view_id: &str,
        id: &str,
        lines: Value,
    ) -> Result<bool, HostError> {
        let out = self
            .request(
                "view.appendLines",
                json!({"viewId": view_id, "id": id, "lines": lines}),
            )
            .await?;
        Ok(field(out, "open").as_bool().unwrap_or(false))
    }

    pub async fn view_clear_lines(&self, view_id: &str, id: &str) -> Result<(), HostError> {
        self.unit("view.clearLines", json!({"viewId": view_id, "id": id}))
            .await
    }

    pub async fn view_close(&self, view_id: &str) -> Result<(), HostError> {
        self.unit("view.close", json!({"viewId": view_id})).await
    }

    pub async fn sidebar_update(&self, params: Value) -> Result<bool, HostError> {
        Ok(
            field(self.request("sidebar.update", params).await?, "shown")
                .as_bool()
                .unwrap_or(false),
        )
    }

    pub async fn float_show(&self, params: Value) -> Result<(), HostError> {
        self.unit("float.show", params).await
    }

    pub async fn float_update(&self, params: Value) -> Result<bool, HostError> {
        Ok(field(self.request("float.update", params).await?, "shown")
            .as_bool()
            .unwrap_or(false))
    }

    pub async fn float_hide(&self, id: &str) -> Result<(), HostError> {
        self.unit("float.hide", json!({"id": id})).await
    }

    pub async fn screen_create(
        &self,
        name: &str,
        title: Option<&str>,
        scoped: bool,
    ) -> Result<String, HostError> {
        let params = Params::new()
            .with("name", name)
            .maybe("title", title)
            .with("scoped", scoped);
        let out = self.request("screen.create", params.done()).await?;
        decode("screen.create", field(out, "id"))
    }

    pub async fn screen_delete(&self, id: &str) -> Result<(), HostError> {
        self.unit("screen.delete", json!({"id": id})).await
    }

    pub async fn screen_configure(&self, id: Option<&str>, scoped: bool) -> Result<(), HostError> {
        self.unit("screen.configure", json!({"id": id, "scoped": scoped}))
            .await
    }

    /// The folders (`root`s) the sidebar lists while that screen is current; `None` lists
    /// every folder. Needs the `screenFolders` capability.
    pub async fn screen_set_folders(
        &self,
        id: Option<&str>,
        folders: Option<&[String]>,
    ) -> Result<(), HostError> {
        self.unit("screen.folders.set", json!({"id": id, "folders": folders}))
            .await
    }

    pub async fn screen_list(&self) -> Result<Vec<ScreenInfo>, HostError> {
        self.call("screen.list", json!({})).await
    }

    pub async fn screen_enter(&self, id: Option<&str>) -> Result<(), HostError> {
        self.unit("screen.enter", json!({"id": id})).await
    }

    pub async fn tab_move_to_screen(
        &self,
        tab_id: &str,
        screen: Option<&str>,
        follow: bool,
    ) -> Result<(), HostError> {
        self.unit(
            "tab.moveToScreen",
            json!({"tabId": tab_id, "screen": screen, "follow": follow}),
        )
        .await
    }

    pub async fn tab_add_to_screen(
        &self,
        tab_id: &str,
        screen: Option<&str>,
    ) -> Result<(), HostError> {
        self.unit(
            "tab.addToScreen",
            json!({"tabId": tab_id, "screen": screen}),
        )
        .await
    }

    pub async fn tab_remove_from_screen(
        &self,
        tab_id: &str,
        screen: Option<&str>,
    ) -> Result<(), HostError> {
        self.unit(
            "tab.removeFromScreen",
            json!({"tabId": tab_id, "screen": screen}),
        )
        .await
    }

    pub async fn layout_get(&self, screen: Option<&str>) -> Result<Value, HostError> {
        self.request("layout.get", Params::new().maybe("screen", screen).done())
            .await
    }

    pub async fn layout_set(&self, screen: Option<&str>, tree: Value) -> Result<(), HostError> {
        self.unit(
            "layout.set",
            Params::new()
                .maybe("screen", screen)
                .with("tree", tree)
                .done(),
        )
        .await
    }

    pub async fn pane_focus(&self, tab_id: &str) -> Result<(), HostError> {
        self.unit("pane.focus", json!({"tabId": tab_id})).await
    }

    pub async fn pane_focus_toward(&self, dir: Dir) -> Result<(), HostError> {
        self.unit("pane.focusToward", json!({"dir": dir})).await
    }

    pub async fn pane_swap_toward(&self, dir: Dir) -> Result<(), HostError> {
        self.unit("pane.swapToward", json!({"dir": dir})).await
    }

    pub async fn pane_place(
        &self,
        tab_id: &str,
        how: How,
        target: Option<&str>,
    ) -> Result<(), HostError> {
        let params = Params::new()
            .with("tabId", tab_id)
            .with("how", to_value(how))
            .maybe("target", target);
        self.unit("pane.place", params.done()).await
    }

    pub async fn pane_unplace(&self, tab_id: &str) -> Result<(), HostError> {
        self.unit("pane.unplace", json!({"tabId": tab_id})).await
    }

    pub async fn pane_drop_at_edge(&self, tab_id: &str, edge: Edge) -> Result<(), HostError> {
        self.unit("pane.dropAtEdge", json!({"tabId": tab_id, "edge": edge}))
            .await
    }

    pub async fn pane_zoom(&self, tab_id: Option<&str>) -> Result<(), HostError> {
        self.unit("pane.zoom", Params::new().maybe("tabId", tab_id).done())
            .await
    }

    pub async fn pane_equalize(&self) -> Result<(), HostError> {
        self.unit("pane.equalize", json!({})).await
    }

    pub async fn pane_undo(&self) -> Result<(), HostError> {
        self.unit("pane.undo", json!({})).await
    }

    pub async fn pane_pin(&self, tab_id: &str) -> Result<(), HostError> {
        self.unit("pane.pin", json!({"tabId": tab_id})).await
    }

    pub async fn sidebar_show(&self, view: &str) -> Result<(), HostError> {
        self.unit("sidebar.show", json!({"view": view})).await
    }

    pub async fn sidebar_toggle(&self) -> Result<(), HostError> {
        self.unit("sidebar.toggle", json!({})).await
    }

    pub async fn strip_set(&self, items: Vec<StripItem>) -> Result<(), HostError> {
        self.unit("sidebar.strip.set", json!({"items": items}))
            .await
    }

    pub async fn strip_clear(&self) -> Result<(), HostError> {
        self.unit("sidebar.strip.clear", json!({})).await
    }

    pub async fn app_actions(&self) -> Result<Vec<AppAction>, HostError> {
        self.call("app.actions", json!({})).await
    }

    pub async fn app_run(&self, id: &str, args: Option<Value>) -> Result<(), HostError> {
        self.unit(
            "app.run",
            Params::new().with("id", id).maybe("args", args).done(),
        )
        .await
    }

    pub async fn settings_app_get(&self, key: Option<&str>) -> Result<Value, HostError> {
        self.request("settings.app.get", Params::new().maybe("key", key).done())
            .await
    }

    pub async fn settings_app_set(&self, key: &str, value: Value) -> Result<(), HostError> {
        self.unit("settings.app.set", json!({"key": key, "value": value}))
            .await
    }

    pub async fn settings_plugin_get(&self, plugin: &str, key: &str) -> Result<Value, HostError> {
        self.request("settings.plugin.get", json!({"plugin": plugin, "key": key}))
            .await
    }

    pub async fn settings_plugin_set(
        &self,
        plugin: &str,
        key: &str,
        value: Value,
    ) -> Result<(), HostError> {
        self.unit(
            "settings.plugin.set",
            json!({"plugin": plugin, "key": key, "value": value}),
        )
        .await
    }

    pub async fn tab_close(
        &self,
        tab_id: &str,
        caller_tab_id: Option<&str>,
    ) -> Result<(), HostError> {
        self.unit(
            "tab.close",
            Params::new()
                .with("tabId", tab_id)
                .maybe("callerTabId", caller_tab_id)
                .done(),
        )
        .await
    }

    pub async fn reader_open_file(&self, path: &str) -> Result<String, HostError> {
        self.tab_id("reader.openFile", json!({"path": path})).await
    }

    pub async fn folders_add(&self, path: &str) -> Result<(), HostError> {
        self.unit("folders.add", json!({"path": path})).await
    }

    pub async fn folders_remove(&self, path: &str) -> Result<(), HostError> {
        self.unit("folders.remove", json!({"path": path})).await
    }
}
