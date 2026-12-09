use std::sync::{Arc, Mutex};
use std::time::Duration;

use maestria_plugin::testing::FakeHost;
use maestria_plugin::{
    Badge, CommandCtx, Event, HostError, InitInfo, StripItem, ToolResult, ViewAction, plugin,
};
use serde_json::{Value, json};
use tokio::sync::{Notify, mpsc};

fn slot<T>() -> Arc<Mutex<Option<T>>> {
    Arc::new(Mutex::new(None))
}

async fn recv<T>(rx: &mut mpsc::UnboundedReceiver<T>) -> T {
    tokio::time::timeout(Duration::from_secs(5), rx.recv())
        .await
        .expect("o plugin não respondeu a tempo")
        .expect("canal fechado")
}

#[tokio::test]
async fn initialize_reports_capabilities() {
    let info = slot::<InitInfo>();
    let seen = slot::<(i64, i64)>();
    let (info_w, seen_w) = (info.clone(), seen.clone());
    let fake = FakeHost::start(
        plugin()
            .on_initialize(move |i| {
                let info_w = info_w.clone();
                async move {
                    *info_w.lock().unwrap() = Some(i);
                }
            })
            .on_command("caps", move |host, _| {
                let seen_w = seen_w.clone();
                async move {
                    *seen_w.lock().unwrap() =
                        Some((host.capability("layout"), host.capability("nope")));
                    Ok(())
                }
            }),
    );

    fake.initialize(&[("screens", 1), ("layout", 2)])
        .await
        .unwrap();
    fake.invoke_command("caps", None).await.unwrap();

    let info = info.lock().unwrap().clone().unwrap();
    assert_eq!(info.api_version, 1);
    assert_eq!(info.capabilities.get("screens"), Some(&1));
    assert_eq!(info.capabilities.get("layout"), Some(&2));
    assert!(!info.capabilities.contains_key("pluginId"));
    assert_eq!(info.plugin_id, "maestria.test");
    assert!(!info.data_dir.is_empty());
    assert_eq!(seen.lock().unwrap().unwrap(), (2, 0));
}

#[tokio::test]
async fn command_invoke_gets_args() {
    let got = slot::<CommandCtx>();
    let got_w = got.clone();
    let fake = FakeHost::start(plugin().on_command("goto", move |_, ctx| {
        let got_w = got_w.clone();
        async move {
            *got_w.lock().unwrap() = Some(ctx);
            Ok(())
        }
    }));
    fake.initialize(&[]).await.unwrap();

    let out = fake
        .invoke_command("goto", Some(json!({"n": 3})))
        .await
        .unwrap();
    assert_eq!(out, Value::Null);
    let ctx = got.lock().unwrap().clone().unwrap();
    assert_eq!(ctx.command, "goto");
    assert_eq!(ctx.args, Some(json!({"n": 3})));
    assert_eq!(ctx.tab_id.as_deref(), Some("tab1"));
    assert!(!ctx.cwd.is_empty());

    let err = fake.invoke_command("nada", None).await.unwrap_err();
    assert_eq!(err.code, -32602);
    assert!(err.message.contains("nada"), "{}", err.message);
}

#[tokio::test]
async fn tool_call_returns_mcp_content() {
    let fake = FakeHost::start(
        plugin()
            .on_tool(
                "echo",
                |_, call| async move { Ok(ToolResult::json(&call.args)) },
            )
            .on_tool("who", |_, call| async move {
                Ok(ToolResult::text(call.tab_id.unwrap_or_default()))
            }),
    );
    fake.initialize(&[]).await.unwrap();

    assert_eq!(
        fake.call_tool("echo", json!({"a": 1}), None).await,
        json!({"content": [{"type": "text", "text": "{\"a\":1}"}]})
    );
    assert_eq!(
        fake.call_tool("who", json!({}), Some("tab9")).await,
        json!({"content": [{"type": "text", "text": "tab9"}]})
    );
}

#[tokio::test]
async fn tool_error_becomes_is_error() {
    let fake = FakeHost::start(
        plugin()
            .on_tool(
                "boom",
                |_, _| async move { Err(anyhow::anyhow!("deu ruim")) },
            )
            .on_tool(
                "nope",
                |_, _| async move { Ok(ToolResult::error("não deu")) },
            ),
    );
    fake.initialize(&[]).await.unwrap();

    assert_eq!(
        fake.call_tool("boom", json!({}), None).await,
        json!({"content": [{"type": "text", "text": "deu ruim"}], "isError": true})
    );
    assert_eq!(
        fake.call_tool("nope", json!({}), None).await,
        json!({"content": [{"type": "text", "text": "não deu"}], "isError": true})
    );
    assert_eq!(
        fake.call_tool("sumiu", json!({}), None).await["isError"],
        json!(true)
    );
}

#[tokio::test]
async fn host_error_surfaces_code_and_message() {
    let got = slot::<HostError>();
    let got_w = got.clone();
    let fake = FakeHost::start(plugin().on_command("list", move |host, _| {
        let got_w = got_w.clone();
        async move {
            let err = host.sessions_list().await.unwrap_err();
            *got_w.lock().unwrap() = Some(err.clone());
            Err(err.into())
        }
    }));
    fake.respond("sessions.list", |_| {
        Err(HostError {
            code: -32001,
            message: "sem permissão".into(),
        })
    });
    fake.initialize(&[]).await.unwrap();

    let err = fake.invoke_command("list", None).await.unwrap_err();
    assert_eq!(err.code, -32603);
    assert_eq!(err.message, "sem permissão");
    let host_err = got.lock().unwrap().clone().unwrap();
    assert_eq!(host_err.code, -32001);
    assert_eq!(host_err.message, "sem permissão");
    assert_eq!(
        fake.requests()
            .iter()
            .filter(|(m, _)| m == "sessions.list")
            .count(),
        1
    );
}

#[tokio::test]
async fn unknown_request_gets_method_not_found() {
    let fake = FakeHost::start(plugin());
    fake.initialize(&[]).await.unwrap();

    let err = fake
        .request("suggestion.start", json!({}))
        .await
        .unwrap_err();
    assert_eq!(err.code, -32601);
    assert_eq!(err.message, "método desconhecido: suggestion.start");
}

#[tokio::test]
async fn events_are_typed_and_unknown_kept_as_other() {
    let (tx, mut rx) = mpsc::unbounded_channel();
    let fake = FakeHost::start(plugin().on_event(move |_, event| {
        let tx = tx.clone();
        async move {
            tx.send(event).unwrap();
        }
    }));
    fake.initialize(&[]).await.unwrap();

    fake.event("screen.changed", json!({"from": null, "to": "d/2"}))
        .await;
    fake.event(
        "tab.screenChanged",
        json!({"tabId": "t1", "from": "d/2", "to": null}),
    )
    .await;
    fake.event(
        "tab.screensChanged",
        json!({"tabId": "t1", "screens": ["d/2", null]}),
    )
    .await;
    fake.event("focus.changed", json!({"tabId": "t1", "screen": "d/2"}))
        .await;
    fake.event("layout.changed", json!({"screen": null})).await;
    fake.event(
        "session.status",
        json!({"tabId": "t1", "status": "working", "previous": "idle"}),
    )
    .await;
    fake.event("view.closed", json!({"viewId": "v1"})).await;
    fake.event("sidebar.shown", json!({})).await;
    fake.event("coisa.nova", json!({"x": 1})).await;
    fake.event("screen.changed", json!({"to": 5})).await;

    let expected = [
        Event::ScreenChanged {
            from: None,
            to: Some("d/2".into()),
        },
        Event::TabScreenChanged {
            tab_id: "t1".into(),
            from: Some("d/2".into()),
            to: None,
        },
        Event::TabScreensChanged {
            tab_id: "t1".into(),
            screens: vec![Some("d/2".into()), None],
        },
        Event::FocusChanged {
            tab_id: Some("t1".into()),
            screen: Some("d/2".into()),
        },
        Event::LayoutChanged { screen: None },
        Event::SessionStatus(json!({"tabId": "t1", "status": "working", "previous": "idle"})),
        Event::ViewClosed {
            view_id: "v1".into(),
        },
        Event::SidebarShown,
        Event::Other {
            kind: "coisa.nova".into(),
            data: json!({"x": 1}),
        },
        Event::Other {
            kind: "screen.changed".into(),
            data: json!({"to": 5}),
        },
    ];
    for want in expected {
        assert_eq!(recv(&mut rx).await, want);
    }
}

#[tokio::test]
async fn view_action_and_settings_reach_their_handlers() {
    let (tx, mut rx) = mpsc::unbounded_channel();
    let (stx, mut srx) = mpsc::unbounded_channel();
    let fake = FakeHost::start(
        plugin()
            .on_view_action(move |_, action| {
                let tx = tx.clone();
                async move {
                    tx.send(action).unwrap();
                }
            })
            .on_settings_changed(move |_, settings| {
                let stx = stx.clone();
                async move {
                    stx.send(settings).unwrap();
                }
            }),
    );
    fake.initialize(&[]).await.unwrap();

    fake.view_action("strip", "3", json!({})).await;
    fake.settings_changed(json!({"tema": "escuro"})).await;

    assert_eq!(
        recv(&mut rx).await,
        ViewAction {
            view_id: "strip".into(),
            action: "3".into(),
            values: json!({})
        }
    );
    assert_eq!(recv(&mut srx).await, json!({"tema": "escuro"}));
}

#[tokio::test]
async fn slow_handler_does_not_block_others() {
    let gate = Arc::new(Notify::new());
    let gate_w = gate.clone();
    let fake = FakeHost::start(
        plugin()
            .on_command("slow", move |_, _| {
                let gate_w = gate_w.clone();
                async move {
                    gate_w.notified().await;
                    Ok(())
                }
            })
            .on_command("fast", |_, _| async move { Ok(()) }),
    );
    fake.initialize(&[]).await.unwrap();

    let slow = tokio::spawn({
        let fake = fake.clone();
        async move { fake.invoke_command("slow", None).await }
    });
    tokio::time::sleep(Duration::from_millis(20)).await;
    tokio::time::timeout(Duration::from_secs(2), fake.invoke_command("fast", None))
        .await
        .expect("o comando rápido ficou preso atrás do lento")
        .unwrap();
    assert!(!slow.is_finished());

    gate.notify_one();
    slow.await.unwrap().unwrap();
}

#[tokio::test]
async fn non_json_line_is_logged_and_skipped() {
    let fake = FakeHost::start(plugin().on_command("ok", |_, _| async move { Ok(()) }));
    fake.initialize(&[]).await.unwrap();

    fake.send_raw("isso não é json").await;
    fake.invoke_command("ok", None).await.unwrap();

    let log = fake.wait_for("log").await;
    assert!(
        log["message"].as_str().unwrap().contains("isso não é json"),
        "{log}"
    );
}

#[tokio::test]
async fn typed_helpers_send_the_protocol_params() {
    let fake = FakeHost::start(plugin().on_command("go", |host, _| async move {
        let id = host.screen_create("2", Some("desktop 2"), true).await?;
        host.screen_enter(Some(&id)).await?;
        host.screen_enter(None).await?;
        host.screen_configure(None, true).await?;
        host.screen_set_folders(Some(&id), Some(&["/r/a".to_owned()]))
            .await?;
        host.screen_set_folders(None, None).await?;
        host.tab_move_to_screen("tab1", None, false).await?;
        host.tab_add_to_screen("tab1", Some("maestria.test/2"))
            .await?;
        host.tab_remove_from_screen("tab1", None).await?;
        host.strip_set(vec![StripItem {
            id: "2".into(),
            label: "2".into(),
            active: true,
            badge: Some(Badge::Waiting),
            tooltip: None,
            dim: false,
        }])
        .await?;
        let term = host.terminal_read(Some("tab1"), 50).await?;
        anyhow::ensure!(
            term.text == "oi" && term.cursor.row == 1 && term.cols == 80,
            "{term:?}"
        );
        let screens = host.screen_list().await?;
        anyhow::ensure!(
            screens.len() == 2
                && screens[0].id.is_none()
                && screens[1].scoped
                && screens[0].folders.is_none()
                && screens[1].folders == Some(vec!["/r/a".to_owned()]),
            "{screens:?}"
        );
        let sessions = host.sessions_list().await?;
        anyhow::ensure!(
            sessions[0].needs_you
                && sessions[0].screen.as_deref() == Some("x/2")
                && sessions[0].screens == vec![Some("x/2".to_owned()), None],
            "{sessions:?}"
        );
        host.tab_close("tab2", Some("tab1")).await?;
        host.log("pronto");
        Ok(())
    }));
    for method in [
        "screen.enter",
        "screen.configure",
        "screen.folders.set",
        "tab.moveToScreen",
        "tab.addToScreen",
        "tab.removeFromScreen",
        "sidebar.strip.set",
        "tab.close",
    ] {
        fake.respond(method, |_| Ok(Value::Null));
    }
    fake.respond("screen.create", |p| {
        Ok(json!({"id": format!("maestria.test/{}", p["name"].as_str().unwrap())}))
    });
    fake.respond("terminal.read", |_| {
        Ok(json!({"text": "oi", "cursor": {"row": 1, "col": 2}, "rows": 24, "cols": 80, "novo": true}))
    });
    fake.respond("screen.list", |_| {
        Ok(json!([
            {"id": null, "title": "Sessões", "owner": null, "current": true, "scoped": false, "tabs": ["tab1"], "focused": "tab1"},
            {"id": "maestria.test/2", "title": "desktop 2", "owner": "maestria.test", "current": false, "scoped": true, "folders": ["/r/a"], "tabs": [], "focused": null}
        ]))
    });
    fake.respond("sessions.list", |_| {
        Ok(json!([{"id": "tab1", "kind": "claude", "title": "a", "status": "waitingInput", "needsYou": true, "screen": "x/2", "screens": ["x/2", null], "algoNovo": 1}]))
    });
    fake.initialize(&[]).await.unwrap();

    fake.invoke_command("go", None).await.unwrap();

    let sent: Vec<(String, Value)> = fake.requests();
    let want = vec![
        (
            "screen.create",
            json!({"name": "2", "title": "desktop 2", "scoped": true}),
        ),
        ("screen.enter", json!({"id": "maestria.test/2"})),
        ("screen.enter", json!({"id": null})),
        ("screen.configure", json!({"id": null, "scoped": true})),
        (
            "screen.folders.set",
            json!({"id": "maestria.test/2", "folders": ["/r/a"]}),
        ),
        ("screen.folders.set", json!({"id": null, "folders": null})),
        (
            "tab.moveToScreen",
            json!({"tabId": "tab1", "screen": null, "follow": false}),
        ),
        (
            "tab.addToScreen",
            json!({"tabId": "tab1", "screen": "maestria.test/2"}),
        ),
        (
            "tab.removeFromScreen",
            json!({"tabId": "tab1", "screen": null}),
        ),
        (
            "sidebar.strip.set",
            json!({"items": [{"id": "2", "label": "2", "active": true, "badge": "waiting"}]}),
        ),
        ("terminal.read", json!({"tabId": "tab1", "scrollback": 50})),
        ("screen.list", json!({})),
        ("sessions.list", json!({})),
        ("tab.close", json!({"tabId": "tab2", "callerTabId": "tab1"})),
        ("log", json!({"message": "pronto"})),
    ];
    let got: Vec<(&str, Value)> = sent.iter().map(|(m, p)| (m.as_str(), p.clone())).collect();
    assert_eq!(got, want);
}

#[tokio::test]
async fn shutdown_ends_run() {
    let fake = FakeHost::start(plugin());
    fake.initialize(&[]).await.unwrap();

    fake.shutdown().await.unwrap();
}

#[tokio::test]
async fn eof_right_after_a_request_still_flushes_the_reply() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    let (mut host_in, plugin_in) = tokio::io::duplex(4096);
    let (plugin_out, mut host_out) = tokio::io::duplex(4096);
    let run = tokio::spawn(
        plugin()
            .on_initialize(|_| async {
                tokio::time::sleep(Duration::from_millis(50)).await;
            })
            .run_on(plugin_in, plugin_out),
    );

    host_in
        .write_all(b"{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"initialize\",\"params\":{}}\n")
        .await
        .unwrap();
    drop(host_in);

    let mut out = String::new();
    tokio::time::timeout(Duration::from_secs(5), host_out.read_to_string(&mut out))
        .await
        .expect("o plugin não terminou")
        .unwrap();
    run.await.unwrap().unwrap();

    let reply: Value = serde_json::from_str(out.lines().next().expect("sem resposta")).unwrap();
    assert_eq!(reply["id"], 1);
    assert_eq!(reply["result"], json!({}));
}

#[tokio::test]
async fn eof_fails_host_requests_blocking_a_handler_quickly() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    let (mut host_in, plugin_in) = tokio::io::duplex(4096);
    let (plugin_out, mut host_out) = tokio::io::duplex(4096);
    let run = tokio::spawn(
        plugin()
            .on_command("wait", |host, _| async move {
                host.request("never.answered", json!({})).await?;
                Ok(())
            })
            .run_on(plugin_in, plugin_out),
    );

    host_in
        .write_all(
            b"{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"command.invoke\",\"params\":{\"command\":\"wait\",\"context\":{}}}\n",
        )
        .await
        .unwrap();
    tokio::time::sleep(Duration::from_millis(100)).await;
    drop(host_in);

    let started = std::time::Instant::now();
    let mut out = String::new();
    tokio::time::timeout(Duration::from_secs(5), host_out.read_to_string(&mut out))
        .await
        .expect("o plugin não terminou")
        .unwrap();
    run.await.unwrap().unwrap();
    assert!(started.elapsed() < Duration::from_secs(1));

    let reply = out
        .lines()
        .filter_map(|l| serde_json::from_str::<Value>(l).ok())
        .find(|m| m["id"] == 1)
        .expect("sem resposta");
    assert!(reply.get("error").is_some());
}

#[tokio::test]
async fn unscripted_host_method_answers_with_a_named_error() {
    let fake = FakeHost::start(plugin().on_command("ask", |host, _| async move {
        host.request("sessions.list", json!({})).await?;
        Ok(())
    }));
    fake.initialize(&[]).await.unwrap();

    let err = fake.invoke_command("ask", None).await.unwrap_err();

    assert!(err.message.contains("sessions.list"), "{err}");
}
