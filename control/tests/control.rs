use maestria_plugin::testing::FakeHost;
use serde_json::{Value, json};

const ALL: &[(&str, i64)] = &[
    ("screens", 1),
    ("layout", 1),
    ("terminalRead", 1),
    ("appControl", 1),
    ("replicate", 1),
];

async fn ready() -> FakeHost {
    ready_with(ALL).await
}

async fn ready_with(capabilities: &[(&str, i64)]) -> FakeHost {
    let fake = FakeHost::start(control::build());
    for method in [
        "screen.create",
        "screen.delete",
        "screen.enter",
        "tab.moveToScreen",
        "tab.addToScreen",
        "tab.removeFromScreen",
        "layout.set",
        "pane.focus",
        "pane.focusToward",
        "pane.swapToward",
        "pane.place",
        "pane.unplace",
        "pane.zoom",
        "pane.equalize",
        "pane.undo",
        "terminal.sendText",
        "terminal.sendKeys",
        "app.run",
        "settings.app.set",
        "settings.plugin.set",
        "sidebar.show",
        "tab.close",
    ] {
        fake.respond(method, |_| Ok(Value::Null));
    }
    fake.respond("screen.list", |_| {
        Ok(json!([{"id": null, "title": "sessões", "current": true, "scoped": false, "tabs": ["t1"]}]))
    });
    fake.respond("sessions.list", |_| {
        Ok(json!([{"id": "t1", "kind": "claude"}]))
    });
    fake.respond("sessions.focused", |_| {
        Ok(json!({"id": "t1", "kind": "claude"}))
    });
    fake.respond("layout.get", |_| {
        Ok(json!({"tree": {"tab": "t1"}, "focused": "t1", "zoomed": null}))
    });
    fake.respond("session.openClaude", |_| Ok(json!({"tabId": "t2"})));
    fake.respond("session.openShell", |_| Ok(json!({"tabId": "t3"})));
    fake.respond("session.rename", |p| Ok(json!({"title": p["title"]})));
    fake.respond("reader.openFile", |_| Ok(json!({"tabId": "t4"})));
    fake.respond("terminal.read", |_| {
        Ok(json!({"text": "oi", "cursor": {"row": 0, "col": 2}, "rows": 24, "cols": 80}))
    });
    fake.respond("app.actions", |_| {
        Ok(json!([{"id": "sidebar", "label": "Lateral", "key": "ctrl+b", "ui": false, "source": "app"}]))
    });
    fake.respond("settings.app.get", |_| Ok(json!({"theme": "dark"})));
    fake.respond("settings.plugin.get", |_| Ok(json!("v")));
    fake.initialize(capabilities).await.unwrap();
    fake
}

async fn call(fake: &FakeHost, tool: &str, args: Value) -> Value {
    fake.call_tool(tool, args, Some("me")).await
}

fn text(result: &Value) -> String {
    result["content"][0]["text"].as_str().unwrap().to_owned()
}

fn is_error(result: &Value) -> bool {
    result["isError"].as_bool().unwrap_or(false)
}

fn sent(fake: &FakeHost, method: &str) -> Value {
    fake.requests()
        .into_iter()
        .find(|(m, _)| m == method)
        .unwrap_or_else(|| panic!("{method} não foi chamado"))
        .1
}

fn called(fake: &FakeHost, method: &str) -> bool {
    fake.requests().iter().any(|(m, _)| m == method)
}

#[tokio::test]
async fn state_gathers_screens_layout_sessions_and_focus() {
    let fake = ready().await;
    let result = call(&fake, "control_state", json!({})).await;
    assert!(!is_error(&result));
    let state: Value = serde_json::from_str(&text(&result)).unwrap();
    assert_eq!(state["screens"][0]["title"], "sessões");
    assert_eq!(state["layout"]["focused"], "t1");
    assert_eq!(state["sessions"][0]["id"], "t1");
    assert_eq!(state["focused"]["id"], "t1");
}

#[tokio::test]
async fn state_shows_which_claude_owns_a_hidden_shell() {
    let fake = ready().await;
    fake.respond("sessions.list", |_| {
        Ok(json!([{"id": "t1", "kind": "claude"}, {"id": "t3", "kind": "shell", "shellOf": "t1"}]))
    });
    let result = call(&fake, "control_state", json!({})).await;
    let state: Value = serde_json::from_str(&text(&result)).unwrap();
    assert!(state["sessions"][0].get("shellOf").is_none());
    assert_eq!(state["sessions"][1]["shellOf"], "t1");
}

#[tokio::test]
async fn tabs_open_claude() {
    let fake = ready().await;
    let result = call(
        &fake,
        "control_tabs",
        json!({"action": "open_claude", "cwd": "/p", "prompt": "oi"}),
    )
    .await;
    assert_eq!(text(&result), r#"{"tabId":"t2"}"#);
    assert_eq!(
        sent(&fake, "session.openClaude"),
        json!({"cwd": "/p", "prompt": "oi"})
    );
}

#[tokio::test]
async fn tabs_open_shell() {
    let fake = ready().await;
    call(
        &fake,
        "control_tabs",
        json!({"action": "open_shell", "cwd": "/p", "command": "ls", "title": "x"}),
    )
    .await;
    assert_eq!(
        sent(&fake, "session.openShell"),
        json!({"cwd": "/p", "command": "ls", "label": "x"})
    );
}

#[tokio::test]
async fn tabs_open_file_focus_rename_and_move() {
    let fake = ready().await;
    call(
        &fake,
        "control_tabs",
        json!({"action": "open_file", "path": "/a.md"}),
    )
    .await;
    assert_eq!(sent(&fake, "reader.openFile"), json!({"path": "/a.md"}));
    call(
        &fake,
        "control_tabs",
        json!({"action": "focus", "tabId": "t2"}),
    )
    .await;
    assert_eq!(sent(&fake, "pane.focus"), json!({"tabId": "t2"}));
    call(
        &fake,
        "control_tabs",
        json!({"action": "rename", "tabId": "t2", "title": "novo"}),
    )
    .await;
    assert_eq!(
        sent(&fake, "session.rename"),
        json!({"tabId": "t2", "title": "novo"})
    );
    call(
        &fake,
        "control_tabs",
        json!({"action": "move_to_screen", "tabId": "t2", "screen": "maestria.desktops/2", "follow": true}),
    )
    .await;
    assert_eq!(
        sent(&fake, "tab.moveToScreen"),
        json!({"tabId": "t2", "screen": "maestria.desktops/2", "follow": true})
    );
}

#[tokio::test]
async fn replicate_to_screen_adds_the_tab_to_a_screen() {
    let fake = ready().await;
    call(
        &fake,
        "control_tabs",
        json!({"action": "replicate_to_screen", "tabId": "t2", "screen": "maestria.desktops/2"}),
    )
    .await;
    assert_eq!(
        sent(&fake, "tab.addToScreen"),
        json!({"tabId": "t2", "screen": "maestria.desktops/2"})
    );
}

#[tokio::test]
async fn remove_from_screen_defaults_to_the_callers_tab() {
    let fake = ready().await;
    call(
        &fake,
        "control_tabs",
        json!({"action": "remove_from_screen", "screen": "maestria.desktops/2"}),
    )
    .await;
    assert_eq!(
        sent(&fake, "tab.removeFromScreen"),
        json!({"tabId": "me", "screen": "maestria.desktops/2"})
    );
}

#[tokio::test]
async fn replicating_needs_the_replicate_capability() {
    let fake = ready_with(&[("screens", 1)]).await;
    let result = call(
        &fake,
        "control_tabs",
        json!({"action": "replicate_to_screen", "tabId": "t2", "screen": "x"}),
    )
    .await;
    assert!(is_error(&result));
    assert!(!called(&fake, "tab.addToScreen"));
}

#[tokio::test]
async fn close_tab_calls_host_with_caller() {
    let fake = ready().await;
    let result = call(&fake, "control_close_tab", json!({"tabId": "t2"})).await;
    assert!(!is_error(&result));
    assert_eq!(
        sent(&fake, "tab.close"),
        json!({"tabId": "t2", "callerTabId": "me"})
    );
}

#[tokio::test]
async fn close_own_tab_is_refused() {
    let fake = ready().await;
    let result = call(&fake, "control_close_tab", json!({"tabId": "me"})).await;
    assert!(is_error(&result));
    assert_eq!(text(&result), "não dá pra fechar a própria aba");
    assert!(!called(&fake, "tab.close"));
}

#[tokio::test]
async fn layout_actions_map_to_methods() {
    let fake = ready().await;
    let cases = [
        (
            json!({"action": "get", "screen": "s"}),
            "layout.get",
            json!({"screen": "s"}),
        ),
        (
            json!({"action": "set", "tree": {"tab": "t1"}}),
            "layout.set",
            json!({"tree": {"tab": "t1"}}),
        ),
        (
            json!({"action": "place", "tabId": "t2", "how": "beside"}),
            "pane.place",
            json!({"tabId": "t2", "how": "beside"}),
        ),
        (
            json!({"action": "unplace", "tabId": "t2"}),
            "pane.unplace",
            json!({"tabId": "t2"}),
        ),
        (
            json!({"action": "swap", "dir": "left"}),
            "pane.swapToward",
            json!({"dir": "left"}),
        ),
        (
            json!({"action": "focus_toward", "dir": "down"}),
            "pane.focusToward",
            json!({"dir": "down"}),
        ),
        (json!({"action": "zoom"}), "pane.zoom", json!({})),
        (json!({"action": "equalize"}), "pane.equalize", json!({})),
        (json!({"action": "undo"}), "pane.undo", json!({})),
    ];
    for (args, method, params) in cases {
        let result = call(&fake, "control_layout", args).await;
        assert!(!is_error(&result), "{method}: {}", text(&result));
        assert_eq!(sent(&fake, method), params, "{method}");
    }
}

#[tokio::test]
async fn screens_actions_map_to_methods() {
    let fake = ready().await;
    call(
        &fake,
        "control_screens",
        json!({"action": "enter", "id": "a/b"}),
    )
    .await;
    assert_eq!(sent(&fake, "screen.enter"), json!({"id": "a/b"}));
    call(&fake, "control_screens", json!({"action": "enter"})).await;
    call(
        &fake,
        "control_screens",
        json!({"action": "create", "name": "x", "title": "X"}),
    )
    .await;
    assert_eq!(
        sent(&fake, "screen.create"),
        json!({"name": "x", "title": "X", "scoped": false})
    );
    call(
        &fake,
        "control_screens",
        json!({"action": "delete", "id": "a/x"}),
    )
    .await;
    assert_eq!(sent(&fake, "screen.delete"), json!({"id": "a/x"}));
    let listed = call(&fake, "control_screens", json!({"action": "list"})).await;
    assert!(text(&listed).contains("sessões"));
}

#[tokio::test]
async fn terminal_actions_map_to_methods() {
    let fake = ready().await;
    let read = call(
        &fake,
        "control_terminal",
        json!({"action": "read", "tabId": "t2", "scrollback": 50}),
    )
    .await;
    assert!(text(&read).contains("\"oi\""));
    assert_eq!(
        sent(&fake, "terminal.read"),
        json!({"tabId": "t2", "scrollback": 50})
    );
    call(
        &fake,
        "control_terminal",
        json!({"action": "send_text", "text": "ls", "submit": true}),
    )
    .await;
    assert_eq!(
        sent(&fake, "terminal.sendText"),
        json!({"text": "ls", "submit": true})
    );
    call(
        &fake,
        "control_terminal",
        json!({"action": "send_keys", "tabId": "t2", "keys": ["ctrl+c"]}),
    )
    .await;
    assert_eq!(
        sent(&fake, "terminal.sendKeys"),
        json!({"tabId": "t2", "keys": ["ctrl+c"]})
    );
}

#[tokio::test]
async fn terminal_wait_passes_its_params_and_returns_the_host_answer() {
    let mut caps = ALL.to_vec();
    caps.push(("terminalWait", 1));
    let fake = ready_with(&caps).await;
    fake.respond("terminal.sendText", |_| Ok(json!({"since": 42})));
    fake.respond("terminal.markCommands", |_| Ok(json!({"since": 7})));
    fake.respond("terminal.wait", |_| {
        Ok(json!({"status": "finished", "exitCode": 0, "output": "ok\n"}))
    });
    let typed = call(
        &fake,
        "control_terminal",
        json!({"action": "send_text", "tabId": "t3", "text": "make", "submit": true}),
    )
    .await;
    assert_eq!(
        serde_json::from_str::<Value>(&text(&typed)).unwrap(),
        json!({"ok": true, "since": 42})
    );
    let waited = call(
        &fake,
        "control_terminal",
        json!({"action": "wait", "tabId": "t3", "until": "command-finished", "since": 42, "timeoutSec": 1800}),
    )
    .await;
    assert!(text(&waited).contains("\"finished\""));
    assert_eq!(
        sent(&fake, "terminal.wait"),
        json!({"until": "command-finished", "tabId": "t3", "since": 42, "timeoutSec": 1800.0})
    );
    let marked = call(
        &fake,
        "control_terminal",
        json!({"action": "mark_commands", "tabId": "t3"}),
    )
    .await;
    assert!(text(&marked).contains("\"since\":7"));
    assert_eq!(sent(&fake, "terminal.markCommands"), json!({"tabId": "t3"}));
}

#[tokio::test]
async fn terminal_subscribe_names_the_caller_and_returns_the_command() {
    let mut caps = ALL.to_vec();
    caps.push(("terminalWait", 1));
    let fake = ready_with(&caps).await;
    fake.respond("terminal.subscribe", |_| {
        Ok(json!({"id": "watch_1", "url": "http://127.0.0.1:9/watch/watch_1", "command": "curl -sS http://127.0.0.1:9/watch/watch_1"}))
    });
    fake.respond("terminal.unsubscribe", |_| Ok(json!({"cancelled": true})));
    let sub = call(
        &fake,
        "control_terminal",
        json!({"action": "subscribe", "tabId": "t3", "until": "^DONE", "timeoutSec": 3600}),
    )
    .await;
    assert!(text(&sub).contains("curl -sS"));
    assert_eq!(
        sent(&fake, "terminal.subscribe"),
        json!({"until": "^DONE", "tabId": "t3", "timeoutSec": 3600.0, "callerTabId": "me"})
    );
    let off = call(
        &fake,
        "control_terminal",
        json!({"action": "unsubscribe", "id": "watch_1"}),
    )
    .await;
    assert!(text(&off).contains("\"cancelled\":true"));
    assert_eq!(
        sent(&fake, "terminal.unsubscribe"),
        json!({"id": "watch_1"})
    );
}

#[tokio::test]
async fn terminal_wait_needs_a_maestria_that_waits() {
    let fake = ready().await;
    for action in ["wait", "subscribe", "unsubscribe", "mark_commands"] {
        let result = call(
            &fake,
            "control_terminal",
            json!({"action": action, "until": "x", "id": "w"}),
        )
        .await;
        assert!(is_error(&result));
        assert_eq!(text(&result), "precisa da Maestria 3.11 ou mais nova");
    }
    assert!(!called(&fake, "terminal.wait"));
}

#[tokio::test]
async fn app_actions_map_to_methods() {
    let fake = ready().await;
    let actions = call(&fake, "control_app", json!({"action": "actions"})).await;
    assert!(text(&actions).contains("Lateral"));
    call(
        &fake,
        "control_app",
        json!({"action": "run", "id": "sidebar", "args": {"a": 1}}),
    )
    .await;
    assert_eq!(
        sent(&fake, "app.run"),
        json!({"id": "sidebar", "args": {"a": 1}})
    );
    call(
        &fake,
        "control_app",
        json!({"action": "settings_get", "key": "theme"}),
    )
    .await;
    assert_eq!(sent(&fake, "settings.app.get"), json!({"key": "theme"}));
    call(
        &fake,
        "control_app",
        json!({"action": "settings_get", "plugin": "maestria.x", "key": "k"}),
    )
    .await;
    assert_eq!(
        sent(&fake, "settings.plugin.get"),
        json!({"plugin": "maestria.x", "key": "k"})
    );
    call(
        &fake,
        "control_app",
        json!({"action": "sidebar", "view": "sessions"}),
    )
    .await;
    assert_eq!(sent(&fake, "sidebar.show"), json!({"view": "sessions"}));
}

#[tokio::test]
async fn set_setting_targets_app_or_plugin() {
    let fake = ready().await;
    call(
        &fake,
        "control_set_setting",
        json!({"key": "theme", "value": "light"}),
    )
    .await;
    assert_eq!(
        sent(&fake, "settings.app.set"),
        json!({"key": "theme", "value": "light"})
    );
    call(
        &fake,
        "control_set_setting",
        json!({"key": "k", "value": 3, "plugin": "maestria.x"}),
    )
    .await;
    assert_eq!(
        sent(&fake, "settings.plugin.set"),
        json!({"plugin": "maestria.x", "key": "k", "value": 3})
    );
}

#[tokio::test]
async fn set_setting_accepts_null_to_reset() {
    let fake = ready().await;
    call(
        &fake,
        "control_set_setting",
        json!({"key": "theme", "value": null}),
    )
    .await;
    assert_eq!(
        sent(&fake, "settings.app.set"),
        json!({"key": "theme", "value": null})
    );
}

#[tokio::test]
async fn set_setting_still_requires_the_value_key() {
    let fake = ready().await;
    let result = call(&fake, "control_set_setting", json!({"key": "theme"})).await;
    assert!(is_error(&result));
}

#[test]
fn manifest_tools_match_the_registered_names_and_ask_flags() {
    let manifest: Value = serde_json::from_str(include_str!("../maestria-plugin.json")).unwrap();
    let tools = manifest["contributes"]["tools"].as_array().unwrap();
    let names: Vec<&str> = tools.iter().map(|t| t["name"].as_str().unwrap()).collect();
    assert_eq!(names, control::NAMES);
    let asking: Vec<&str> = tools
        .iter()
        .filter(|t| t["ask"] == true)
        .map(|t| t["name"].as_str().unwrap())
        .collect();
    assert_eq!(asking, vec!["control_close_tab", "control_set_setting"]);
    let activation: Vec<String> = names.iter().map(|n| format!("onTool:{n}")).collect();
    assert_eq!(manifest["activationEvents"], json!(activation));
}

#[tokio::test]
async fn host_error_becomes_is_error() {
    let fake = ready().await;
    fake.respond("screen.delete", |_| {
        Err(maestria_plugin::HostError::new(-32602, "tela desconhecida"))
    });
    let result = call(
        &fake,
        "control_screens",
        json!({"action": "delete", "id": "x"}),
    )
    .await;
    assert!(is_error(&result));
    assert_eq!(text(&result), "screen.delete: tela desconhecida");
}

#[tokio::test]
async fn old_maestria_answers_clearly() {
    let fake = FakeHost::start(control::build());
    fake.initialize(&[]).await.unwrap();
    for (tool, args) in [
        ("control_layout", json!({"action": "undo"})),
        ("control_screens", json!({"action": "list"})),
        ("control_terminal", json!({"action": "read"})),
        ("control_app", json!({"action": "actions"})),
        ("control_set_setting", json!({"key": "a", "value": 1})),
        ("control_close_tab", json!({"tabId": "t"})),
    ] {
        let result = call(&fake, tool, args).await;
        assert!(is_error(&result), "{tool}");
        assert_eq!(
            text(&result),
            "precisa da Maestria 3.10 ou mais nova",
            "{tool}"
        );
    }
    assert!(fake.requests().iter().all(|(m, _)| m != "pane.undo"));
}

#[tokio::test]
async fn unknown_action_is_an_error() {
    let fake = ready().await;
    for tool in [
        "control_tabs",
        "control_layout",
        "control_screens",
        "control_terminal",
        "control_app",
    ] {
        let result = call(&fake, tool, json!({"action": "explode"})).await;
        assert!(is_error(&result), "{tool}");
        assert!(text(&result).contains("explode"), "{tool}");
    }
}

#[tokio::test]
async fn missing_required_arg_is_an_error() {
    let fake = ready().await;
    let result = call(&fake, "control_screens", json!({"action": "delete"})).await;
    assert!(is_error(&result));
    assert!(text(&result).contains("id"));
}

#[tokio::test]
async fn open_shell_hidden_ties_the_shell_to_the_caller() {
    let mut caps = ALL.to_vec();
    caps.push(("hiddenShells", 1));
    let fake = ready_with(&caps).await;
    let result = call(
        &fake,
        "control_tabs",
        json!({"action": "open_shell", "hidden": true, "cwd": "/x"}),
    )
    .await;
    assert_eq!(
        sent(&fake, "session.openShell"),
        json!({"cwd": "/x", "shellOf": "me"})
    );
    assert_eq!(text(&result), json!({"tabId": "t3"}).to_string());
}

#[tokio::test]
async fn open_shell_hidden_needs_a_maestria_with_hidden_shells() {
    let fake = ready().await;
    let result = call(
        &fake,
        "control_tabs",
        json!({"action": "open_shell", "hidden": true}),
    )
    .await;
    assert!(is_error(&result));
    assert_eq!(text(&result), "precisa da Maestria 3.12 ou mais nova");
    assert!(!called(&fake, "session.openShell"));
    let plain = call(&fake, "control_tabs", json!({"action": "open_shell"})).await;
    assert!(!is_error(&plain));
}
