mod sidebar;
mod state;

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use anyhow::{Result, bail};
use maestria_plugin::{CommandCtx, Event, Host, PluginBuilder, ScreenInfo, Session, plugin};
use serde_json::Value;
use tokio::sync::Mutex;

use state::{Desktops, FIRST, LAST, OUTSIDE, Op, desktop_of, screen_id};

const COALESCE: Duration = Duration::from_millis(100);
const TOO_OLD: &str = "precisa da Maestria 3.10 ou mais nova";
const TOO_OLD_REPLICATE: &str = "precisa da Maestria 3.10.0 ou mais nova";
const SCREEN_FOLDERS: &str = "screenFolders";
const STRIP_DIM: &str = "strip";
const TOO_OLD_FOLDERS: &str = "as pastas por desktop precisam de uma Maestria mais nova; por enquanto todas aparecem em todo desktop";

#[derive(Default)]
struct Inner {
    desktops: Desktops,
    strip: Option<Value>,
    blocks: Option<Value>,
    settings: Value,
}

#[derive(Default)]
struct Shared {
    inner: Mutex<Inner>,
    scheduled: AtomicBool,
    active: AtomicBool,
}

struct Snapshot {
    cur: u8,
    screens: Vec<u8>,
    sessions: Vec<Session>,
}

impl Snapshot {
    async fn read(host: &Host, inner: &mut Inner) -> Result<Snapshot> {
        let screens = host.screen_list().await?;
        let sessions: Vec<Session> = host
            .sessions_list()
            .await?
            .into_iter()
            .filter(|s| !s.embedded)
            .collect();
        let cur = observe(inner, &screens);
        let screens = screens
            .iter()
            .filter_map(|s| desktop_of(s.id.as_deref()))
            .filter(|n| *n != FIRST)
            .collect();
        Ok(Snapshot {
            cur,
            screens,
            sessions,
        })
    }

    fn existing(&self) -> Vec<u8> {
        let mut all = state::occupied(&self.sessions);
        all.extend(self.screens.iter().copied().filter(|n| *n != self.cur));
        all.sort_unstable();
        all.dedup();
        all
    }
}

fn observe(inner: &mut Inner, screens: &[ScreenInfo]) -> u8 {
    let Some(current) = screens.iter().find(|s| s.current) else {
        return inner.desktops.current;
    };
    match desktop_of(current.id.as_deref()) {
        Some(n) => {
            inner.desktops.enter(n);
            n
        }
        None => OUTSIDE,
    }
}

async fn place_folders(host: &Host, settings: &Value, n: u8) -> Result<()> {
    if host.capability(SCREEN_FOLDERS) == 0 {
        return Ok(());
    }
    let folders = state::folders_of(settings, n, host.capability(SCREEN_FOLDERS) < 2);
    host.screen_set_folders(screen_id(n).as_deref(), folders.as_deref())
        .await?;
    Ok(())
}

async fn place_all_folders(host: &Host, settings: &Value) -> Result<()> {
    if host.capability(SCREEN_FOLDERS) == 0 {
        if (FIRST..=LAST).any(|n| state::folders_of(settings, n, true).is_some()) {
            host.log(TOO_OLD_FOLDERS);
        }
        return Ok(());
    }
    for screen in host.screen_list().await? {
        if let Some(n) = desktop_of(screen.id.as_deref()) {
            place_folders(host, settings, n).await?;
        }
    }
    Ok(())
}

async fn run(host: &Host, inner: &mut Inner, ops: Vec<Op>) -> Result<()> {
    for op in ops {
        match op {
            Op::Create(n) => {
                host.screen_create(&n.to_string(), Some(&format!("desktop {n}")), true)
                    .await?;
                place_folders(host, &inner.settings, n).await?;
            }
            Op::Enter(n) => {
                host.screen_enter(screen_id(n).as_deref()).await?;
                inner.desktops.enter(n);
            }
            Op::Delete(n) => {
                if let Some(id) = screen_id(n) {
                    host.screen_delete(&id).await?;
                }
            }
            Op::Move { tab, to } => {
                host.tab_move_to_screen(&tab, screen_id(to).as_deref(), false)
                    .await?;
            }
            Op::Add { tab, to } => {
                host.tab_add_to_screen(&tab, screen_id(to).as_deref())
                    .await?;
            }
        }
    }
    Ok(())
}

async fn sync(host: &Host, inner: &mut Inner) -> Result<()> {
    let snap = Snapshot::read(host, inner).await?;
    let occupied = state::occupied(&snap.sessions);
    for &n in &snap.screens {
        if n != snap.cur && !occupied.contains(&n) {
            if let Some(id) = screen_id(n) {
                host.screen_delete(&id).await?;
            }
        }
    }
    let every = state::every_desktop(&inner.settings) && host.capability(STRIP_DIM) >= 2;
    let strip = state::strip(&occupied, snap.cur, &state::badges(&snap.sessions), every);
    let strip_json = serde_json::to_value(&strip)?;
    if inner.strip.as_ref() != Some(&strip_json) {
        host.strip_set(strip).await?;
        inner.strip = Some(strip_json);
    }
    let shown = state::shown(&occupied, snap.cur);
    let blocks = sidebar::blocks(&shown, snap.cur, &snap.sessions);
    if inner.blocks.as_ref() != Some(&blocks) {
        host.sidebar_update(serde_json::json!({ "blocks": blocks }))
            .await?;
        inner.blocks = Some(blocks);
    }
    Ok(())
}

fn schedule(shared: &Arc<Shared>, host: &Host) {
    if shared.scheduled.swap(true, Ordering::SeqCst) {
        return;
    }
    let (shared, host) = (shared.clone(), host.clone());
    tokio::spawn(async move {
        tokio::time::sleep(COALESCE).await;
        shared.scheduled.store(false, Ordering::SeqCst);
        let mut inner = shared.inner.lock().await;
        if let Err(e) = sync(&host, &mut inner).await {
            host.log(format!("desktops: {e}"));
        }
    });
}

async fn go(
    host: &Host,
    shared: &Shared,
    pick: impl FnOnce(&Snapshot, &Desktops) -> Option<u8>,
) -> Result<()> {
    let mut inner = shared.inner.lock().await;
    let snap = Snapshot::read(host, &mut inner).await?;
    let Some(target) = pick(&snap, &inner.desktops) else {
        return Ok(());
    };
    run(
        host,
        &mut inner,
        state::plan_goto(snap.cur, target, &snap.existing()),
    )
    .await?;
    sync(host, &mut inner).await
}

async fn send(
    host: &Host,
    shared: &Shared,
    ctx: &CommandCtx,
    target: u8,
    plan: fn(u8, u8, &[u8], &str) -> Vec<Op>,
) -> Result<()> {
    let focused = host.sessions_focused().await?.map(|s| s.id);
    let Some(tab) = focused.or_else(|| ctx.tab_id.clone()) else {
        bail!("nenhuma aba em foco para mandar");
    };
    let mut inner = shared.inner.lock().await;
    let snap = Snapshot::read(host, &mut inner).await?;
    let ops = plan(snap.cur, target, &snap.existing(), &tab);
    run(host, &mut inner, ops).await?;
    sync(host, &mut inner).await
}

fn desktop_arg(ctx: &CommandCtx) -> Result<u8> {
    ctx.args
        .as_ref()
        .and_then(|a| a.get("n"))
        .and_then(Value::as_u64)
        .and_then(|n| u8::try_from(n).ok())
        .filter(|n| (FIRST..=LAST).contains(n))
        .map_or_else(|| bail!("o desktop precisa ser um número de 1 a 9"), Ok)
}

async fn start(host: &Host, shared: &Shared) -> Result<()> {
    host.screen_configure(None, true).await?;
    let settings = match host.settings_get().await {
        Ok(settings) => settings,
        Err(e) => {
            host.log(format!("desktops: configurações: {e}"));
            Value::Null
        }
    };
    for screen in host.screen_list().await? {
        if let Some(n) = desktop_of(screen.id.as_deref()).filter(|n| *n != FIRST) {
            if let Err(e) = host
                .screen_create(&n.to_string(), Some(&format!("desktop {n}")), true)
                .await
            {
                host.log(format!("desktops: desktop {n}: {e}"));
            }
        }
    }
    let mut inner = shared.inner.lock().await;
    if let Err(e) = place_all_folders(host, &settings).await {
        host.log(format!("desktops: pastas: {e}"));
    }
    inner.settings = settings;
    sync(host, &mut inner).await
}

pub fn build() -> PluginBuilder {
    let shared = Arc::new(Shared::default());
    let mut builder = plugin();

    let ready = shared.clone();
    builder = builder.on_ready(move |host| {
        let shared = ready.clone();
        async move {
            if host.capability("screens") == 0 {
                host.log(TOO_OLD);
                let _ = host
                    .show_banner(&format!("desktops: {TOO_OLD}"), false)
                    .await;
                return;
            }
            shared.active.store(true, Ordering::SeqCst);
            if let Err(e) = start(&host, &shared).await {
                host.log(format!("desktops: {e}"));
            }
        }
    });

    let s = shared.clone();
    builder = builder.on_settings_changed(move |host, settings| {
        let s = s.clone();
        async move {
            if !s.active.load(Ordering::SeqCst) {
                return;
            }
            let mut inner = s.inner.lock().await;
            if let Err(e) = place_all_folders(&host, &settings).await {
                host.log(format!("desktops: pastas: {e}"));
            }
            inner.settings = settings;
            if let Err(e) = sync(&host, &mut inner).await {
                host.log(format!("desktops: {e}"));
            }
        }
    });

    let s = shared.clone();
    builder = builder.on_command("goto", move |host, ctx| {
        let s = s.clone();
        async move {
            if !s.active.load(Ordering::SeqCst) {
                return Ok(());
            }
            let n = desktop_arg(&ctx)?;
            go(&host, &s, |_, _| Some(n)).await
        }
    });

    let s = shared.clone();
    builder = builder.on_command("send", move |host, ctx| {
        let s = s.clone();
        async move {
            if !s.active.load(Ordering::SeqCst) {
                return Ok(());
            }
            let n = desktop_arg(&ctx)?;
            send(&host, &s, &ctx, n, state::plan_send).await
        }
    });

    let s = shared.clone();
    builder = builder.on_command("replicate", move |host, ctx| {
        let s = s.clone();
        async move {
            if !s.active.load(Ordering::SeqCst) {
                return Ok(());
            }
            if host.capability("replicate") == 0 {
                host.log(TOO_OLD_REPLICATE);
                host.show_banner(&format!("desktops: {TOO_OLD_REPLICATE}"), false)
                    .await?;
                return Ok(());
            }
            let n = desktop_arg(&ctx)?;
            send(&host, &s, &ctx, n, state::plan_replicate).await
        }
    });

    for (name, forward) in [("next", true), ("prev", false)] {
        let s = shared.clone();
        builder = builder.on_command(name, move |host, _ctx| {
            let s = s.clone();
            async move {
                if !s.active.load(Ordering::SeqCst) {
                    return Ok(());
                }
                go(&host, &s, |snap, _| {
                    Some(state::neighbour(&snap.existing(), snap.cur, forward))
                })
                .await
            }
        });
    }

    let s = shared.clone();
    builder = builder.on_command("last", move |host, _ctx| {
        let s = s.clone();
        async move {
            if !s.active.load(Ordering::SeqCst) {
                return Ok(());
            }
            go(&host, &s, |_, desktops| desktops.previous).await
        }
    });

    let s = shared.clone();
    builder = builder.on_event(move |host, event| {
        let s = s.clone();
        async move {
            if !s.active.load(Ordering::SeqCst) {
                return;
            }
            match event {
                Event::ScreenChanged { to, .. } => {
                    if let Some(n) = desktop_of(to.as_deref()) {
                        s.inner.lock().await.desktops.enter(n);
                    }
                }
                Event::TabScreenChanged { .. }
                | Event::TabScreensChanged { .. }
                | Event::SessionStatus(_)
                | Event::SessionOpened(_)
                | Event::SessionClosed(_)
                | Event::SessionRenamed(_)
                | Event::SessionExited(_)
                | Event::LayoutChanged { .. } => {}
                _ => return,
            }
            schedule(&s, &host);
        }
    });

    let s = shared;
    builder.on_view_action(move |host, action| {
        let s = s.clone();
        async move {
            if !s.active.load(Ordering::SeqCst) {
                return;
            }
            let outcome = match (action.view_id.as_str(), action.action.as_str()) {
                ("strip", n) => match n.parse::<u8>() {
                    Ok(n) => go(&host, &s, |_, _| Some(n)).await,
                    Err(_) => return,
                },
                ("sidebar", a) => match a.split_once(':') {
                    Some(("goto", n)) => match n.parse::<u8>() {
                        Ok(n) => go(&host, &s, |_, _| Some(n)).await,
                        Err(_) => return,
                    },
                    Some(("tab", id)) => host.session_focus(Some(id)).await.map_err(Into::into),
                    _ => return,
                },
                _ => return,
            };
            if let Err(e) = outcome {
                host.log(format!("desktops: {e}"));
            }
        }
    })
}
