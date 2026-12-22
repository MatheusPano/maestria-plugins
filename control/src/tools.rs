use maestria_plugin::{
    Dir, Host, HostError, How, OpenClaude, OpenShell, TerminalWait, ToolCall, ToolResult,
};
use serde_json::{Value, json};

pub const NAMES: &[&str] = &[
    "control_state",
    "control_tabs",
    "control_close_tab",
    "control_layout",
    "control_screens",
    "control_terminal",
    "control_app",
    "control_set_setting",
];

const TOO_OLD: &str = "precisa da Maestria 3.10 ou mais nova";
const TOO_OLD_FOR_HIDDEN: &str = "precisa da Maestria 3.12 ou mais nova";
const TOO_OLD_TO_WAIT: &str = "precisa da Maestria 3.11 ou mais nova";

type Outcome = Result<Value, String>;

struct Args<'a>(&'a Value);

impl Args<'_> {
    fn str(&self, key: &str) -> Option<&str> {
        self.0.get(key).and_then(Value::as_str)
    }

    fn need(&self, key: &str) -> Result<&str, String> {
        self.str(key)
            .ok_or_else(|| format!("falta o argumento \"{key}\""))
    }

    fn value(&self, key: &str) -> Option<Value> {
        self.0.get(key).filter(|v| !v.is_null()).cloned()
    }

    fn need_value(&self, key: &str) -> Result<Value, String> {
        self.0
            .get(key)
            .cloned()
            .ok_or_else(|| format!("falta o argumento \"{key}\""))
    }

    fn flag(&self, key: &str) -> bool {
        self.0.get(key).and_then(Value::as_bool).unwrap_or(false)
    }

    fn number(&self, key: &str) -> Option<u32> {
        self.0
            .get(key)
            .and_then(Value::as_u64)
            .map(|n| n.min(u32::MAX as u64) as u32)
    }

    fn float(&self, key: &str) -> Option<f64> {
        self.0.get(key).and_then(Value::as_f64)
    }

    fn offset(&self, key: &str) -> Option<u64> {
        self.0.get(key).and_then(Value::as_u64)
    }

    fn action(&self) -> Result<&str, String> {
        self.need("action")
    }
}

fn host<T>(method: &str, result: Result<T, HostError>) -> Result<T, String> {
    result.map_err(|e| format!("{method}: {e}"))
}

fn done<T>(method: &str, result: Result<T, HostError>) -> Outcome {
    host(method, result).map(|_| json!({"ok": true}))
}

fn waits(h: &Host) -> Result<(), String> {
    if h.capability("terminalWait") == 0 {
        return Err(TOO_OLD_TO_WAIT.into());
    }
    Ok(())
}

fn wait_args(a: &Args, tab: Option<&str>) -> Result<TerminalWait, String> {
    Ok(TerminalWait {
        until: a.need("until")?.to_owned(),
        tab_id: tab.map(str::to_owned),
        since: a.offset("since"),
        timeout_sec: a.float("timeoutSec"),
        context: a.number("context"),
    })
}

fn typed(since: Option<u64>) -> Value {
    match since {
        Some(since) => json!({"ok": true, "since": since}),
        None => json!({"ok": true}),
    }
}

fn tab_id(tab: String) -> Value {
    json!({"tabId": tab})
}

fn to_json<T: serde::Serialize>(value: T) -> Value {
    serde_json::to_value(value).unwrap_or(Value::Null)
}

fn unknown(action: &str) -> String {
    format!("ação desconhecida: \"{action}\"")
}

fn parse<T: serde::de::DeserializeOwned>(key: &str, text: &str) -> Result<T, String> {
    serde_json::from_value(json!(text))
        .map_err(|_| format!("valor inválido em \"{key}\": \"{text}\""))
}

fn requires(host: &Host, capability: &str) -> Result<(), String> {
    if host.capability(capability) == 0 {
        return Err(TOO_OLD.into());
    }
    Ok(())
}

pub async fn run(host: &Host, call: &ToolCall) -> ToolResult {
    let outcome = match call.tool.as_str() {
        "control_state" => state(host).await,
        "control_tabs" => tabs(host, call).await,
        "control_close_tab" => close_tab(host, call).await,
        "control_layout" => layout(host, call).await,
        "control_screens" => screens(host, call).await,
        "control_terminal" => terminal(host, call).await,
        "control_app" => app(host, call).await,
        "control_set_setting" => set_setting(host, call).await,
        other => Err(format!("ferramenta desconhecida: \"{other}\"")),
    };
    match outcome {
        Ok(value) => ToolResult::json(&value),
        Err(message) => ToolResult::error(message),
    }
}

async fn state(h: &Host) -> Outcome {
    requires(h, "screens")?;
    requires(h, "layout")?;
    let screens = host("screen.list", h.screen_list().await)?;
    let layout = host("layout.get", h.layout_get(None).await)?;
    let sessions = host("sessions.list", h.sessions_list().await)?;
    let focused = host("sessions.focused", h.sessions_focused().await)?;
    Ok(json!({
        "screens": screens,
        "layout": layout,
        "sessions": sessions,
        "focused": focused,
    }))
}

async fn tabs(h: &Host, call: &ToolCall) -> Outcome {
    let a = Args(&call.args);
    let own = || {
        a.str("tabId")
            .or(call.tab_id.as_deref())
            .ok_or_else(|| "falta o argumento \"tabId\"".to_string())
    };
    match a.action()? {
        "open_claude" => {
            let options = OpenClaude {
                cwd: a.str("cwd").map(Into::into),
                prompt: a.str("prompt").map(Into::into),
                label: a.str("title").map(Into::into),
                ..OpenClaude::default()
            };
            host("session.openClaude", h.open_claude(options).await).map(tab_id)
        }
        "open_shell" => {
            let shell_of = if a.flag("hidden") {
                if h.capability("hiddenShells") == 0 {
                    return Err(TOO_OLD_FOR_HIDDEN.into());
                }
                Some(
                    call.tab_id
                        .clone()
                        .ok_or_else(|| "não sei qual é a sua aba".to_string())?,
                )
            } else {
                None
            };
            let options = OpenShell {
                shell_of,
                cwd: a.str("cwd").map(Into::into),
                command: a.str("command").map(Into::into),
                label: a.str("title").map(Into::into),
                ..OpenShell::default()
            };
            host("session.openShell", h.open_shell(options).await).map(tab_id)
        }
        "open_file" => {
            requires(h, "appControl")?;
            host("reader.openFile", h.reader_open_file(a.need("path")?).await).map(tab_id)
        }
        "focus" => {
            requires(h, "layout")?;
            done("pane.focus", h.pane_focus(a.need("tabId")?).await)
        }
        "rename" => {
            let title = host(
                "session.rename",
                h.session_rename(own()?, a.need("title")?).await,
            )?;
            Ok(json!({"title": title}))
        }
        "move_to_screen" => {
            requires(h, "screens")?;
            done(
                "tab.moveToScreen",
                h.tab_move_to_screen(own()?, a.str("screen"), a.flag("follow"))
                    .await,
            )
        }
        "replicate_to_screen" => {
            requires(h, "replicate")?;
            done(
                "tab.addToScreen",
                h.tab_add_to_screen(own()?, a.str("screen")).await,
            )
        }
        "remove_from_screen" => {
            requires(h, "replicate")?;
            done(
                "tab.removeFromScreen",
                h.tab_remove_from_screen(own()?, a.str("screen")).await,
            )
        }
        other => Err(unknown(other)),
    }
}

async fn close_tab(h: &Host, call: &ToolCall) -> Outcome {
    requires(h, "appControl")?;
    let a = Args(&call.args);
    let tab = a.need("tabId")?;
    if call.tab_id.as_deref() == Some(tab) {
        return Err("não dá pra fechar a própria aba".into());
    }
    done("tab.close", h.tab_close(tab, call.tab_id.as_deref()).await)
}

async fn layout(h: &Host, call: &ToolCall) -> Outcome {
    requires(h, "layout")?;
    let a = Args(&call.args);
    let dir = || parse::<Dir>("dir", a.need("dir")?);
    match a.action()? {
        "get" => host("layout.get", h.layout_get(a.str("screen")).await),
        "set" => done(
            "layout.set",
            h.layout_set(a.str("screen"), a.need_value("tree")?).await,
        ),
        "place" => {
            let how = match a.str("how") {
                Some(how) => parse::<How>("how", how)?,
                None => How::Auto,
            };
            done(
                "pane.place",
                h.pane_place(a.need("tabId")?, how, None).await,
            )
        }
        "unplace" => done("pane.unplace", h.pane_unplace(a.need("tabId")?).await),
        "swap" => done("pane.swapToward", h.pane_swap_toward(dir()?).await),
        "focus_toward" => done("pane.focusToward", h.pane_focus_toward(dir()?).await),
        "zoom" => done("pane.zoom", h.pane_zoom(a.str("tabId")).await),
        "equalize" => done("pane.equalize", h.pane_equalize().await),
        "undo" => done("pane.undo", h.pane_undo().await),
        other => Err(unknown(other)),
    }
}

async fn screens(h: &Host, call: &ToolCall) -> Outcome {
    requires(h, "screens")?;
    let a = Args(&call.args);
    match a.action()? {
        "list" => host("screen.list", h.screen_list().await).map(to_json),
        "enter" => done("screen.enter", h.screen_enter(a.str("id")).await),
        "create" => {
            let id = host(
                "screen.create",
                h.screen_create(a.need("name")?, a.str("title"), false)
                    .await,
            )?;
            Ok(json!({"id": id}))
        }
        "delete" => done("screen.delete", h.screen_delete(a.need("id")?).await),
        other => Err(unknown(other)),
    }
}

async fn terminal(h: &Host, call: &ToolCall) -> Outcome {
    let a = Args(&call.args);
    let tab = a.str("tabId");
    match a.action()? {
        "read" => {
            requires(h, "terminalRead")?;
            let scrollback = a.number("scrollback").unwrap_or(0);
            host("terminal.read", h.terminal_read(tab, scrollback).await).map(to_json)
        }
        "send_text" => {
            let since = host(
                "terminal.sendText",
                h.terminal_send_text(tab, a.need("text")?, a.flag("submit"))
                    .await,
            )?;
            Ok(typed(since))
        }
        "wait" => {
            waits(h)?;
            host("terminal.wait", h.terminal_wait(wait_args(&a, tab)?).await)
        }
        "subscribe" => {
            waits(h)?;
            let caller = call.tab_id.as_deref();
            host(
                "terminal.subscribe",
                h.terminal_subscribe(wait_args(&a, tab)?, caller).await,
            )
        }
        "unsubscribe" => {
            waits(h)?;
            host(
                "terminal.unsubscribe",
                h.terminal_unsubscribe(a.need("id")?).await,
            )
        }
        "mark_commands" => {
            waits(h)?;
            let since = host("terminal.markCommands", h.terminal_mark_commands(tab).await)?;
            Ok(typed(since))
        }
        "send_keys" => done(
            "terminal.sendKeys",
            h.terminal_send_keys(tab, a.need_value("keys")?).await,
        ),
        other => Err(unknown(other)),
    }
}

async fn app(h: &Host, call: &ToolCall) -> Outcome {
    requires(h, "appControl")?;
    let a = Args(&call.args);
    match a.action()? {
        "actions" => host("app.actions", h.app_actions().await).map(to_json),
        "run" => done("app.run", h.app_run(a.need("id")?, a.value("args")).await),
        "settings_get" => match a.str("plugin") {
            Some(plugin) => host(
                "settings.plugin.get",
                h.settings_plugin_get(plugin, a.need("key")?).await,
            ),
            None => host("settings.app.get", h.settings_app_get(a.str("key")).await),
        },
        "sidebar" => done("sidebar.show", h.sidebar_show(a.need("view")?).await),
        other => Err(unknown(other)),
    }
}

async fn set_setting(h: &Host, call: &ToolCall) -> Outcome {
    requires(h, "appControl")?;
    let a = Args(&call.args);
    let key = a.need("key")?;
    let value = a.need_value("value")?;
    match a.str("plugin") {
        Some(plugin) => done(
            "settings.plugin.set",
            h.settings_plugin_set(plugin, key, value).await,
        ),
        None => done("settings.app.set", h.settings_app_set(key, value).await),
    }
}
