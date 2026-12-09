use maestria_plugin::{Badge, Session};
use serde_json::{Value, json};

use crate::state::{badge_of, memberships};

fn tone(badge: Option<Badge>) -> Option<&'static str> {
    match badge {
        Some(Badge::Waiting) => Some("yellow"),
        Some(Badge::Working) => Some("green"),
        None => None,
    }
}

pub fn blocks(existing: &[u8], current: u8, sessions: &[Session]) -> Value {
    let mut items = Vec::new();
    for &n in existing {
        let tabs: Vec<&Session> = sessions
            .iter()
            .filter(|s| memberships(s).contains(&n))
            .collect();
        items.push(json!({
            "title": format!("Desktop {n}"),
            "strong": true,
            "selected": n == current,
            "meta": tabs.len().to_string(),
            "action": format!("goto:{n}"),
        }));
        for tab in tabs {
            let mut item = json!({
                "title": tab.title,
                "indent": 1,
                "action": format!("tab:{}", tab.id),
            });
            if let Some(label) = tab.status_label.as_deref().filter(|l| !l.is_empty()) {
                item["subtitle"] = json!(label);
            }
            if let Some(tone) = tone(badge_of(tab)) {
                item["status"] = json!(tone);
            }
            items.push(item);
        }
    }
    json!([{"type": "list", "flat": true, "items": items}])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lists_each_desktop_with_its_tabs_and_marks_the_current() {
        let sessions = [
            Session {
                id: "t1".into(),
                title: "api".into(),
                kind: "claude".into(),
                needs_you: true,
                status_label: Some("Esperando você".into()),
                ..Session::default()
            },
            Session {
                id: "t2".into(),
                title: "web".into(),
                screen: Some("maestria.desktops/2".into()),
                ..Session::default()
            },
        ];
        let blocks = blocks(&[1, 2], 2, &sessions);
        let items = blocks[0]["items"].as_array().unwrap();
        assert_eq!(items.len(), 4);
        assert_eq!(items[0]["selected"], false);
        assert_eq!(items[0]["action"], "goto:1");
        assert_eq!(items[1]["status"], "yellow");
        assert_eq!(items[1]["action"], "tab:t1");
        assert_eq!(items[2]["selected"], true);
        assert_eq!(items[3]["title"], "web");
    }

    #[test]
    fn a_replicated_tab_is_listed_under_each_of_its_desktops() {
        let sessions = [Session {
            id: "t1".into(),
            title: "api".into(),
            screen: Some("maestria.desktops/2".into()),
            screens: vec![Some("maestria.desktops/2".into()), None],
            ..Session::default()
        }];
        let blocks = blocks(&[1, 2], 1, &sessions);
        let items = blocks[0]["items"].as_array().unwrap();
        assert_eq!(items.len(), 4);
        assert_eq!(items[0]["meta"], "1");
        assert_eq!(items[1]["action"], "tab:t1");
        assert_eq!(items[2]["meta"], "1");
        assert_eq!(items[3]["action"], "tab:t1");
    }
}
