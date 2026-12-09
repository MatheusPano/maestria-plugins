use serde::Deserialize;
use serde::de::DeserializeOwned;
use serde_json::{Map, Value};

#[derive(Debug, Clone, PartialEq)]
pub enum Event {
    ScreenChanged {
        from: Option<String>,
        to: Option<String>,
    },
    TabScreenChanged {
        tab_id: String,
        from: Option<String>,
        to: Option<String>,
    },
    TabScreensChanged {
        tab_id: String,
        screens: Vec<Option<String>>,
    },
    FocusChanged {
        tab_id: Option<String>,
        screen: Option<String>,
    },
    LayoutChanged {
        screen: Option<String>,
    },
    SessionStatus(Value),
    SessionOpened(Value),
    SessionClosed(Value),
    SessionExited(Value),
    SessionRenamed(Value),
    SessionContext(Value),
    SidebarShown,
    SidebarHidden,
    ViewClosed {
        view_id: String,
    },
    Hook(Value),
    Other {
        kind: String,
        data: Value,
    },
}

#[derive(Deserialize)]
struct Move {
    #[serde(default)]
    from: Option<String>,
    #[serde(default)]
    to: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TabMove {
    tab_id: String,
    #[serde(default)]
    from: Option<String>,
    #[serde(default)]
    to: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TabScreens {
    tab_id: String,
    #[serde(default)]
    screens: Vec<Option<String>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Focus {
    #[serde(default)]
    tab_id: Option<String>,
    #[serde(default)]
    screen: Option<String>,
}

#[derive(Deserialize)]
struct Layout {
    #[serde(default)]
    screen: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Closed {
    view_id: String,
}

fn typed<T: DeserializeOwned>(data: &Value) -> Option<T> {
    serde_json::from_value(data.clone()).ok()
}

impl Event {
    pub fn from_params(params: &Value) -> Event {
        let mut data: Map<String, Value> = params.as_object().cloned().unwrap_or_default();
        let kind = match data.remove("type") {
            Some(Value::String(kind)) => kind,
            _ => String::new(),
        };
        let data = Value::Object(data);
        let parsed = match kind.as_str() {
            "screen.changed" => typed::<Move>(&data).map(|m| Event::ScreenChanged {
                from: m.from,
                to: m.to,
            }),
            "tab.screenChanged" => typed::<TabMove>(&data).map(|m| Event::TabScreenChanged {
                tab_id: m.tab_id,
                from: m.from,
                to: m.to,
            }),
            "tab.screensChanged" => typed::<TabScreens>(&data).map(|m| Event::TabScreensChanged {
                tab_id: m.tab_id,
                screens: m.screens,
            }),
            "focus.changed" => typed::<Focus>(&data).map(|f| Event::FocusChanged {
                tab_id: f.tab_id,
                screen: f.screen,
            }),
            "layout.changed" => {
                typed::<Layout>(&data).map(|l| Event::LayoutChanged { screen: l.screen })
            }
            "session.status" => Some(Event::SessionStatus(data.clone())),
            "session.opened" => Some(Event::SessionOpened(data.clone())),
            "session.closed" => Some(Event::SessionClosed(data.clone())),
            "session.exited" => Some(Event::SessionExited(data.clone())),
            "session.renamed" => Some(Event::SessionRenamed(data.clone())),
            "session.context" => Some(Event::SessionContext(data.clone())),
            "sidebar.shown" => Some(Event::SidebarShown),
            "sidebar.hidden" => Some(Event::SidebarHidden),
            "view.closed" => {
                typed::<Closed>(&data).map(|c| Event::ViewClosed { view_id: c.view_id })
            }
            "hook" => Some(Event::Hook(data.clone())),
            _ => None,
        };
        parsed.unwrap_or(Event::Other { kind, data })
    }

    pub fn kind(&self) -> &str {
        match self {
            Event::ScreenChanged { .. } => "screen.changed",
            Event::TabScreenChanged { .. } => "tab.screenChanged",
            Event::TabScreensChanged { .. } => "tab.screensChanged",
            Event::FocusChanged { .. } => "focus.changed",
            Event::LayoutChanged { .. } => "layout.changed",
            Event::SessionStatus(_) => "session.status",
            Event::SessionOpened(_) => "session.opened",
            Event::SessionClosed(_) => "session.closed",
            Event::SessionExited(_) => "session.exited",
            Event::SessionRenamed(_) => "session.renamed",
            Event::SessionContext(_) => "session.context",
            Event::SidebarShown => "sidebar.shown",
            Event::SidebarHidden => "sidebar.hidden",
            Event::ViewClosed { .. } => "view.closed",
            Event::Hook(_) => "hook",
            Event::Other { kind, .. } => kind,
        }
    }
}
