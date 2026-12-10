use maestria_plugin::testing::FakeHost;
use serde_json::{Value, json};

const SCREENS: &[(&str, i64)] = &[("screens", 1)];

fn acknowledge(fake: &FakeHost) {
    for method in [
        "screen.configure",
        "screen.folders.set",
        "screen.enter",
        "screen.delete",
        "sidebar.strip.set",
        "sidebar.update",
        "tab.moveToScreen",
        "tab.addToScreen",
        "session.focus",
        "window.showBanner",
    ] {
        fake.respond(method, |_| Ok(Value::Null));
    }
}

fn host() -> FakeHost {
    let fake = FakeHost::start(desktops::build());
    acknowledge(&fake);
    fake.respond("screen.list", |_| {
        Ok(json!([{"id": null, "title": "sessões", "current": true, "scoped": true, "tabs": []}]))
    });
    fake.respond("sessions.list", |_| Ok(json!([])));
    fake.respond("settings.get", |_| Ok(json!({})));
    fake.respond("sessions.focused", |_| {
        Ok(json!({"id": "tab9", "kind": "claude"}))
    });
    fake.respond("screen.create", |p| {
        Ok(json!({"id": format!("maestria.desktops/{}", p["name"].as_str().unwrap())}))
    });
    fake
}

fn methods(fake: &FakeHost) -> Vec<String> {
    fake.requests().into_iter().map(|(m, _)| m).collect()
}

#[tokio::test]
async fn startup_scopes_sessions_and_sets_strip() {
    let fake = host();
    fake.initialize(SCREENS).await.unwrap();
    let configure = fake.wait_for("screen.configure").await;
    assert_eq!(configure, json!({"id": null, "scoped": true}));
    let strip = fake.wait_for("sidebar.strip.set").await;
    assert_eq!(strip["items"][0]["label"], "1");
    assert_eq!(strip["items"][0]["active"], true);
    let sidebar = fake.wait_for("sidebar.update").await;
    assert_eq!(sidebar["blocks"][0]["type"], "list");
}

#[tokio::test]
async fn startup_readopts_existing_desktop_screens() {
    let fake = host();
    fake.respond("screen.list", |_| {
        Ok(json!([
            {"id": null, "title": "sessões", "current": true},
            {"id": "maestria.desktops/4", "title": "desktop 4", "current": false}
        ]))
    });
    fake.initialize(SCREENS).await.unwrap();
    let created = fake.wait_for("screen.create").await;
    assert_eq!(created["name"], "4");
    assert_eq!(created["scoped"], true);
}

#[tokio::test]
async fn old_maestria_logs_and_stays_quiet() {
    let fake = host();
    fake.initialize(&[]).await.unwrap();
    fake.wait_for("window.showBanner").await;
    fake.invoke_command("goto", Some(json!({"n": 3})))
        .await
        .unwrap();
    assert!(fake.logs().iter().any(|l| l.contains("Maestria 3.10")));
    assert!(methods(&fake).iter().all(|m| !m.starts_with("screen.")));
    assert!(methods(&fake).iter().all(|m| !m.starts_with("sidebar.")));
}

#[tokio::test]
async fn keybinding_goto_3_enters_desktop_3() {
    let fake = host();
    fake.initialize(SCREENS).await.unwrap();
    fake.wait_for("sidebar.strip.set").await;
    fake.invoke_command("goto", Some(json!({"n": 3})))
        .await
        .unwrap();
    let requests = fake.requests();
    let created = requests.iter().find(|(m, _)| m == "screen.create").unwrap();
    assert_eq!(created.1["name"], "3");
    let entered = requests.iter().find(|(m, _)| m == "screen.enter").unwrap();
    assert_eq!(entered.1, json!({"id": "maestria.desktops/3"}));
}

#[tokio::test]
async fn strip_click_goes_to_desktop() {
    let fake = host();
    fake.initialize(SCREENS).await.unwrap();
    fake.wait_for("sidebar.strip.set").await;
    fake.view_action("strip", "5", json!({})).await;
    let entered = fake.wait_for("screen.enter").await;
    assert_eq!(entered, json!({"id": "maestria.desktops/5"}));
}

#[tokio::test]
async fn send_moves_the_focused_tab_without_following() {
    let fake = host();
    fake.initialize(SCREENS).await.unwrap();
    fake.wait_for("sidebar.strip.set").await;
    fake.invoke_command("send", Some(json!({"n": 2})))
        .await
        .unwrap();
    let moved = fake.wait_for("tab.moveToScreen").await;
    assert_eq!(
        moved,
        json!({"tabId": "tab9", "screen": "maestria.desktops/2", "follow": false})
    );
    assert!(!methods(&fake).contains(&"screen.enter".to_owned()));
}

const REPLICATE: &[(&str, i64)] = &[("screens", 1), ("replicate", 1)];

#[tokio::test]
async fn replicate_creates_the_desktop_and_adds_without_entering() {
    let fake = host();
    fake.initialize(REPLICATE).await.unwrap();
    fake.wait_for("sidebar.strip.set").await;
    fake.invoke_command("replicate", Some(json!({"n": 4})))
        .await
        .unwrap();
    let created = fake.wait_for("screen.create").await;
    assert_eq!(created["name"], "4");
    let added = fake.wait_for("tab.addToScreen").await;
    assert_eq!(
        added,
        json!({"tabId": "tab9", "screen": "maestria.desktops/4"})
    );
    let names = methods(&fake);
    assert!(!names.contains(&"screen.enter".to_owned()));
    assert!(!names.contains(&"tab.moveToScreen".to_owned()));
}

#[tokio::test]
async fn replicate_to_the_current_desktop_is_a_noop() {
    let fake = host();
    fake.initialize(REPLICATE).await.unwrap();
    fake.wait_for("sidebar.strip.set").await;
    fake.invoke_command("replicate", Some(json!({"n": 1})))
        .await
        .unwrap();
    let names = methods(&fake);
    assert!(!names.contains(&"tab.addToScreen".to_owned()));
    assert!(!names.contains(&"screen.create".to_owned()));
}

#[tokio::test]
async fn replicate_without_the_capability_banners() {
    let fake = host();
    fake.initialize(SCREENS).await.unwrap();
    fake.wait_for("sidebar.strip.set").await;
    fake.invoke_command("replicate", Some(json!({"n": 4})))
        .await
        .unwrap();
    let banner = fake.wait_for("window.showBanner").await;
    assert!(banner["text"].to_string().contains("3.10.0 ou mais nova"));
    assert!(!methods(&fake).contains(&"tab.addToScreen".to_owned()));
}

#[tokio::test]
async fn a_replica_keeps_its_desktop_occupied_and_listed() {
    let fake = stateful_host(json!([
        {"id": "a", "kind": "shell", "title": "a", "screen": null,
         "screens": [null, "maestria.desktops/3"]}
    ]));
    fake.initialize(REPLICATE).await.unwrap();
    let strip = fake.wait_for("sidebar.strip.set").await;
    let labels: Vec<&str> = strip["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|i| i["label"].as_str().unwrap())
        .collect();
    assert_eq!(labels, ["1", "3"]);
    let sidebar = fake.wait_for("sidebar.update").await;
    let items = sidebar["blocks"][0]["items"].as_array().unwrap();
    assert_eq!(items.len(), 4);
    assert!(
        fake.requests()
            .iter()
            .all(|(m, p)| m != "screen.delete" || p["id"] != "maestria.desktops/3")
    );
}

#[tokio::test]
async fn screens_changed_event_resyncs_the_sidebar() {
    let fake = stateful_host(json!([]));
    fake.initialize(REPLICATE).await.unwrap();
    fake.wait_for("sidebar.update").await;
    let before = fake
        .requests()
        .iter()
        .filter(|(m, _)| m == "sessions.list")
        .count();
    fake.event(
        "tab.screensChanged",
        json!({"tabId": "x", "screens": [null, "maestria.desktops/3"]}),
    )
    .await;
    tokio::time::sleep(std::time::Duration::from_millis(600)).await;
    let after = fake
        .requests()
        .iter()
        .filter(|(m, _)| m == "sessions.list")
        .count();
    assert!(after > before);
}

#[tokio::test]
async fn sidebar_click_on_a_tab_focuses_it() {
    let fake = host();
    fake.initialize(SCREENS).await.unwrap();
    fake.wait_for("sidebar.strip.set").await;
    fake.view_action("sidebar", "tab:tab7", json!({})).await;
    let focused: Value = fake.wait_for("session.focus").await;
    assert_eq!(focused, json!({"tabId": "tab7"}));
}

#[tokio::test]
async fn leaving_an_empty_desktop_deletes_its_screen() {
    let fake = host();
    fake.respond("screen.list", |_| {
        Ok(json!([
            {"id": null, "current": false},
            {"id": "maestria.desktops/3", "current": true}
        ]))
    });
    fake.initialize(SCREENS).await.unwrap();
    fake.wait_for("sidebar.strip.set").await;
    fake.invoke_command("goto", Some(json!({"n": 1})))
        .await
        .unwrap();
    let deleted = fake.wait_for("screen.delete").await;
    assert_eq!(deleted, json!({"id": "maestria.desktops/3"}));
}

#[tokio::test]
async fn bad_desktop_number_is_an_error() {
    let fake = host();
    fake.initialize(SCREENS).await.unwrap();
    fake.wait_for("sidebar.strip.set").await;
    let out = fake.invoke_command("goto", Some(json!({"n": 12}))).await;
    assert!(out.is_err());
}

fn stateful_host(sessions: Value) -> FakeHost {
    let fake = FakeHost::start(desktops::build());
    acknowledge(&fake);
    let current = std::sync::Arc::new(std::sync::Mutex::new(Value::Null));
    let seen = current.clone();
    fake.respond("screen.list", move |_| {
        let now = seen.lock().unwrap().clone();
        Ok(json!([
            {"id": null, "current": now.is_null()},
            {"id": "maestria.desktops/3", "current": now == json!("maestria.desktops/3")},
            {"id": "maestria.desktops/5", "current": now == json!("maestria.desktops/5")}
        ]))
    });
    fake.respond("screen.enter", move |p| {
        *current.lock().unwrap() = p["id"].clone();
        Ok(Value::Null)
    });
    fake.respond("sessions.list", move |_| Ok(sessions.clone()));
    fake.respond("sessions.focused", |_| Ok(Value::Null));
    fake.respond("screen.create", |p| {
        Ok(json!({"id": format!("maestria.desktops/{}", p["name"].as_str().unwrap())}))
    });
    fake
}

fn on_screens() -> Value {
    json!([
        {"id": "a", "kind": "shell", "title": "a", "screen": "maestria.desktops/3"},
        {"id": "b", "kind": "shell", "title": "b", "screen": "maestria.desktops/5"}
    ])
}

fn entered(fake: &FakeHost) -> Vec<Value> {
    fake.requests()
        .into_iter()
        .filter(|(m, _)| m == "screen.enter")
        .map(|(_, p)| p["id"].clone())
        .collect()
}

#[tokio::test]
async fn next_and_prev_cycle_through_occupied_desktops() {
    let fake = stateful_host(on_screens());
    fake.initialize(SCREENS).await.unwrap();
    fake.wait_for("sidebar.strip.set").await;
    fake.invoke_command("next", None).await.unwrap();
    fake.invoke_command("next", None).await.unwrap();
    fake.invoke_command("prev", None).await.unwrap();
    assert_eq!(
        entered(&fake),
        vec![
            json!("maestria.desktops/3"),
            json!("maestria.desktops/5"),
            json!("maestria.desktops/3")
        ]
    );
}

#[tokio::test]
async fn last_returns_to_the_previous_desktop() {
    let fake = stateful_host(on_screens());
    fake.initialize(SCREENS).await.unwrap();
    fake.wait_for("sidebar.strip.set").await;
    fake.invoke_command("goto", Some(json!({"n": 3})))
        .await
        .unwrap();
    fake.invoke_command("last", None).await.unwrap();
    assert_eq!(
        entered(&fake),
        vec![json!("maestria.desktops/3"), Value::Null]
    );
}

#[tokio::test]
async fn embedded_tabs_do_not_occupy_desktops() {
    let fake = stateful_host(json!([
        {"id": "e", "kind": "shell", "title": "e", "embedded": true, "screen": "maestria.desktops/3"}
    ]));
    fake.initialize(SCREENS).await.unwrap();
    let strip = fake.wait_for("sidebar.strip.set").await;
    assert_eq!(strip["items"].as_array().unwrap().len(), 1);
}

#[tokio::test]
async fn rename_and_exit_events_resync_the_sidebar() {
    for kind in ["session.renamed", "session.exited"] {
        let fake = stateful_host(json!([]));
        fake.initialize(SCREENS).await.unwrap();
        fake.wait_for("sidebar.update").await;
        let before = fake
            .requests()
            .iter()
            .filter(|(m, _)| m == "sessions.list")
            .count();
        fake.event(kind, json!({"tabId": "x"})).await;
        tokio::time::sleep(std::time::Duration::from_millis(600)).await;
        let after = fake
            .requests()
            .iter()
            .filter(|(m, _)| m == "sessions.list")
            .count();
        assert!(after > before, "{kind}");
    }
}

#[tokio::test]
async fn startup_keeps_recreating_screens_after_a_failure() {
    let fake = stateful_host(json!([]));
    fake.respond("screen.create", |p| {
        if p["name"] == "3" {
            Err(maestria_plugin::HostError::new(-32000, "falhou"))
        } else {
            Ok(json!({"id": "x"}))
        }
    });
    fake.initialize(SCREENS).await.unwrap();
    fake.wait_for("sidebar.strip.set").await;
    let created: Vec<Value> = fake
        .requests()
        .into_iter()
        .filter(|(m, _)| m == "screen.create")
        .map(|(_, p)| p["name"].clone())
        .collect();
    assert_eq!(created, vec![json!("3"), json!("5")]);
    assert!(fake.logs().iter().any(|l| l.contains("falhou")));
}

const FOLDERS: &[(&str, i64)] = &[("screens", 1), ("screenFolders", 1)];

fn folder_calls(fake: &FakeHost) -> Vec<Value> {
    fake.requests()
        .into_iter()
        .filter(|(m, _)| m == "screen.folders.set")
        .map(|(_, p)| p)
        .collect()
}

async fn settled(fake: &FakeHost) {
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    fake.wait_for("sidebar.strip.set").await;
}

#[tokio::test]
async fn startup_gives_each_desktop_its_folders_and_the_rest_every_folder() {
    let fake = host();
    fake.respond("settings.get", |_| {
        Ok(json!({"folders1": ["/r/gerentes"], "folders2": [], "folders4": ["/r/atrium", "/r/atlas"]}))
    });
    fake.respond("screen.list", |_| {
        Ok(json!([
            {"id": null, "title": "sessões", "current": true},
            {"id": "maestria.desktops/2", "title": "desktop 2", "current": false},
            {"id": "maestria.desktops/4", "title": "desktop 4", "current": false},
            {"id": "outro.plugin/x", "title": "x", "current": false}
        ]))
    });
    fake.initialize(FOLDERS).await.unwrap();
    settled(&fake).await;
    assert_eq!(
        folder_calls(&fake),
        vec![
            json!({"id": null, "folders": ["/r/gerentes"]}),
            json!({"id": "maestria.desktops/2", "folders": null}),
            json!({"id": "maestria.desktops/4", "folders": ["/r/atrium", "/r/atlas"]}),
        ]
    );
}

#[tokio::test]
async fn with_screen_folders_2_an_empty_list_is_no_folder_and_null_every_folder() {
    let fake = host();
    fake.respond("settings.get", |_| {
        Ok(json!({"folders1": null, "folders2": [], "folders4": ["/r/atlas"]}))
    });
    fake.respond("screen.list", |_| {
        Ok(json!([
            {"id": null, "title": "sessões", "current": true},
            {"id": "maestria.desktops/2", "title": "desktop 2", "current": false},
            {"id": "maestria.desktops/4", "title": "desktop 4", "current": false}
        ]))
    });
    fake.initialize(&[("screens", 1), ("screenFolders", 2)])
        .await
        .unwrap();
    settled(&fake).await;
    assert_eq!(
        folder_calls(&fake),
        vec![
            json!({"id": null, "folders": null}),
            json!({"id": "maestria.desktops/2", "folders": []}),
            json!({"id": "maestria.desktops/4", "folders": ["/r/atlas"]}),
        ]
    );
}

#[tokio::test]
async fn a_new_desktop_gets_its_folders_before_you_enter_it() {
    let fake = host();
    fake.respond("settings.get", |_| {
        Ok(json!({"folders3": ["/r/lms", "/r/triinco"]}))
    });
    fake.initialize(FOLDERS).await.unwrap();
    settled(&fake).await;
    fake.invoke_command("goto", Some(json!({"n": 3})))
        .await
        .unwrap();
    let order: Vec<(String, Value)> = fake
        .requests()
        .into_iter()
        .filter(|(m, p)| m == "screen.enter" || (m == "screen.folders.set" && !p["id"].is_null()))
        .collect();
    assert_eq!(
        order,
        vec![
            (
                "screen.folders.set".to_owned(),
                json!({"id": "maestria.desktops/3", "folders": ["/r/lms", "/r/triinco"]})
            ),
            (
                "screen.enter".to_owned(),
                json!({"id": "maestria.desktops/3"})
            ),
        ]
    );
}

#[tokio::test]
async fn changing_the_settings_reapplies_the_folders() {
    let fake = host();
    fake.respond("settings.get", |_| Ok(json!({"folders1": ["/r/gerentes"]})));
    fake.initialize(FOLDERS).await.unwrap();
    settled(&fake).await;
    fake.settings_changed(json!({"folders1": [], "folders2": ["/r/lms"]}))
        .await;
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    assert_eq!(
        folder_calls(&fake),
        vec![
            json!({"id": null, "folders": ["/r/gerentes"]}),
            json!({"id": null, "folders": null}),
        ]
    );
    fake.invoke_command("goto", Some(json!({"n": 2})))
        .await
        .unwrap();
    assert_eq!(
        folder_calls(&fake).last(),
        Some(&json!({"id": "maestria.desktops/2", "folders": ["/r/lms"]}))
    );
}

#[tokio::test]
async fn an_older_maestria_keeps_every_folder_and_says_why() {
    let fake = host();
    fake.respond("settings.get", |_| Ok(json!({"folders1": ["/r/gerentes"]})));
    fake.initialize(SCREENS).await.unwrap();
    settled(&fake).await;
    fake.invoke_command("goto", Some(json!({"n": 2})))
        .await
        .unwrap();
    assert!(folder_calls(&fake).is_empty());
    assert!(fake.logs().iter().any(|l| l.contains("pastas por desktop")));
}
