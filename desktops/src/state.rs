use std::collections::{BTreeSet, HashMap};

use maestria_plugin::{Badge, Session, StripItem};
use serde_json::Value;

pub const OUTSIDE: u8 = 0;
pub const FIRST: u8 = 1;
pub const LAST: u8 = 9;
const PREFIX: &str = "maestria.desktops/";

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Op {
    Create(u8),
    Enter(u8),
    Delete(u8),
    Move { tab: String, to: u8 },
    Add { tab: String, to: u8 },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Desktops {
    pub current: u8,
    pub previous: Option<u8>,
}

impl Default for Desktops {
    fn default() -> Self {
        Desktops {
            current: FIRST,
            previous: None,
        }
    }
}

impl Desktops {
    pub fn enter(&mut self, to: u8) {
        if to != self.current {
            self.previous = Some(self.current);
            self.current = to;
        }
    }
}

pub fn screen_id(n: u8) -> Option<String> {
    (n != FIRST).then(|| format!("{PREFIX}{n}"))
}

pub fn desktop_of(screen: Option<&str>) -> Option<u8> {
    let Some(id) = screen else { return Some(FIRST) };
    id.strip_prefix(PREFIX)?
        .parse()
        .ok()
        .filter(|n| (FIRST + 1..=LAST).contains(n))
}

fn deletable(n: u8) -> bool {
    (FIRST + 1..=LAST).contains(&n)
}

/// The folders the `foldersN` setting gives desktop `n`; `None` (every folder) when it is `null`
/// or missing. An empty list means no folder, unless `empty_is_all`: a Maestria older than
/// `screenFolders: 2` has no "every folder" value and saves `[]` for it.
pub fn folders_of(settings: &Value, n: u8, empty_is_all: bool) -> Option<Vec<String>> {
    let list: Vec<String> = settings
        .get(format!("folders{n}"))?
        .as_array()?
        .iter()
        .filter_map(|v| v.as_str().map(str::to_owned))
        .collect();
    (!(empty_is_all && list.is_empty())).then_some(list)
}

pub fn plan_goto(cur: u8, target: u8, existing: &[u8]) -> Vec<Op> {
    if cur == target {
        return Vec::new();
    }
    let mut ops = Vec::new();
    if !existing.contains(&target) {
        ops.push(Op::Create(target));
    }
    ops.push(Op::Enter(target));
    if deletable(cur) && !existing.contains(&cur) {
        ops.push(Op::Delete(cur));
    }
    ops
}

pub fn plan_send(cur: u8, target: u8, existing: &[u8], tab: &str) -> Vec<Op> {
    if cur == target {
        return Vec::new();
    }
    let mut ops = Vec::new();
    if !existing.contains(&target) {
        ops.push(Op::Create(target));
    }
    ops.push(Op::Move {
        tab: tab.to_owned(),
        to: target,
    });
    ops
}

pub fn plan_replicate(cur: u8, target: u8, existing: &[u8], tab: &str) -> Vec<Op> {
    if cur == target {
        return Vec::new();
    }
    let mut ops = Vec::new();
    if !existing.contains(&target) {
        ops.push(Op::Create(target));
    }
    ops.push(Op::Add {
        tab: tab.to_owned(),
        to: target,
    });
    ops
}

pub fn memberships(session: &Session) -> Vec<u8> {
    let mut all: BTreeSet<u8> = if session.screens.is_empty() {
        desktop_of(session.screen.as_deref()).into_iter().collect()
    } else {
        session
            .screens
            .iter()
            .filter_map(|s| desktop_of(s.as_deref()))
            .collect()
    };
    all.remove(&OUTSIDE);
    all.into_iter().collect()
}

pub fn shown(existing: &[u8], current: u8) -> Vec<u8> {
    let all: BTreeSet<u8> = existing
        .iter()
        .copied()
        .chain([current])
        .filter(|n| *n != OUTSIDE)
        .collect();
    all.into_iter().collect()
}

pub fn neighbour(existing: &[u8], cur: u8, forward: bool) -> u8 {
    let all = shown(existing, cur);
    let Some(first) = all.first().copied() else {
        return cur;
    };
    let last = all.last().copied().unwrap_or(first);
    match all.iter().position(|n| *n == cur) {
        Some(i) if forward => all[(i + 1) % all.len()],
        Some(i) => all[(i + all.len() - 1) % all.len()],
        None if forward => first,
        None => last,
    }
}

pub fn strip(
    existing: &[u8],
    current: u8,
    status: &HashMap<u8, Badge>,
    every: bool,
) -> Vec<StripItem> {
    let shown = shown(existing, current);
    let slots: Vec<u8> = if every {
        (FIRST..=LAST).collect()
    } else {
        shown.clone()
    };
    slots
        .into_iter()
        .map(|n| StripItem {
            id: n.to_string(),
            label: n.to_string(),
            active: n == current,
            badge: status.get(&n).copied(),
            tooltip: None,
            dim: !shown.contains(&n),
        })
        .collect()
}

pub fn every_desktop(settings: &Value) -> bool {
    settings
        .get("allDesktops")
        .and_then(Value::as_bool)
        .unwrap_or(false)
}

pub fn badge_of(session: &Session) -> Option<Badge> {
    if session.kind != "claude" || session.done || session.exited {
        return None;
    }
    if session.needs_you {
        return Some(Badge::Waiting);
    }
    matches!(session.status.as_str(), "working" | "tool").then_some(Badge::Working)
}

pub fn badges(sessions: &[Session]) -> HashMap<u8, Badge> {
    let mut out: HashMap<u8, Badge> = HashMap::new();
    for session in sessions {
        let Some(badge) = badge_of(session) else {
            continue;
        };
        for n in memberships(session) {
            let entry = out.entry(n).or_insert(badge);
            if badge == Badge::Waiting {
                *entry = Badge::Waiting;
            }
        }
    }
    out
}

pub fn occupied(sessions: &[Session]) -> Vec<u8> {
    let mut all: BTreeSet<u8> = sessions.iter().flat_map(memberships).collect();
    all.insert(FIRST);
    all.into_iter().collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn folders_come_from_the_setting_of_each_desktop_and_null_means_all() {
        let settings = serde_json::json!({
            "folders1": ["/r/gerentes"],
            "folders2": ["/r/lms", "/r/triinco"],
            "folders3": [],
            "folders4": "nada",
            "folders5": null,
        });
        assert_eq!(
            folders_of(&settings, 1, false),
            Some(vec!["/r/gerentes".to_owned()])
        );
        assert_eq!(
            folders_of(&settings, 2, false),
            Some(vec!["/r/lms".to_owned(), "/r/triinco".to_owned()])
        );
        assert_eq!(folders_of(&settings, 3, false), Some(Vec::new()));
        assert_eq!(folders_of(&settings, 4, false), None);
        assert_eq!(folders_of(&settings, 5, false), None);
        assert_eq!(folders_of(&settings, 6, false), None);
        assert_eq!(folders_of(&Value::Null, 1, false), None);
    }

    #[test]
    fn an_older_maestria_saves_every_folder_as_an_empty_list() {
        let settings = serde_json::json!({"folders1": [], "folders2": ["/r/lms"]});
        assert_eq!(folders_of(&settings, 1, true), None);
        assert_eq!(
            folders_of(&settings, 2, true),
            Some(vec!["/r/lms".to_owned()])
        );
    }

    #[test]
    fn goto_creates_and_enters() {
        assert_eq!(plan_goto(1, 3, &[1]), vec![Op::Create(3), Op::Enter(3)]);
        assert_eq!(plan_goto(1, 3, &[1, 3]), vec![Op::Enter(3)]);
    }

    #[test]
    fn goto_current_is_a_noop() {
        assert!(plan_goto(3, 3, &[1, 3]).is_empty());
    }

    #[test]
    fn leaving_an_empty_desktop_deletes_it() {
        assert_eq!(plan_goto(3, 1, &[1]), vec![Op::Enter(1), Op::Delete(3)]);
        assert_eq!(plan_goto(3, 1, &[1, 3]), vec![Op::Enter(1)]);
    }

    #[test]
    fn desktop_one_is_never_deleted() {
        assert_eq!(plan_goto(1, 2, &[]), vec![Op::Create(2), Op::Enter(2)]);
        assert!(!plan_goto(OUTSIDE, 2, &[1, 2]).contains(&Op::Delete(OUTSIDE)));
    }

    #[test]
    fn send_to_current_is_a_noop() {
        assert!(plan_send(2, 2, &[1, 2], "tab1").is_empty());
    }

    #[test]
    fn send_creates_target_without_following() {
        assert_eq!(
            plan_send(1, 4, &[1], "tab1"),
            vec![
                Op::Create(4),
                Op::Move {
                    tab: "tab1".into(),
                    to: 4
                }
            ]
        );
        assert_eq!(
            plan_send(1, 4, &[1, 4], "tab1"),
            vec![Op::Move {
                tab: "tab1".into(),
                to: 4
            }]
        );
    }

    #[test]
    fn replicate_to_current_is_a_noop() {
        assert!(plan_replicate(2, 2, &[1, 2], "tab1").is_empty());
    }

    #[test]
    fn replicate_creates_target_and_adds_without_following() {
        assert_eq!(
            plan_replicate(1, 4, &[1], "tab1"),
            vec![
                Op::Create(4),
                Op::Add {
                    tab: "tab1".into(),
                    to: 4
                }
            ]
        );
        assert_eq!(
            plan_replicate(1, 4, &[1, 4], "tab1"),
            vec![Op::Add {
                tab: "tab1".into(),
                to: 4
            }]
        );
    }

    #[test]
    fn occupancy_and_badges_count_every_membership() {
        let replicated = Session {
            kind: "claude".into(),
            status: "working".into(),
            screen: Some("maestria.desktops/2".into()),
            screens: vec![
                Some("maestria.desktops/2".into()),
                None,
                Some("maestria.desktops/5".into()),
            ],
            ..Session::default()
        };
        assert_eq!(memberships(&replicated), vec![1, 2, 5]);
        assert_eq!(occupied(std::slice::from_ref(&replicated)), vec![1, 2, 5]);
        let got = badges(std::slice::from_ref(&replicated));
        assert_eq!(got.get(&5), Some(&Badge::Working));
        assert_eq!(got.get(&1), Some(&Badge::Working));
    }

    #[test]
    fn memberships_fall_back_to_screen_on_older_hosts() {
        let session = Session {
            screen: Some("maestria.desktops/3".into()),
            ..Session::default()
        };
        assert_eq!(memberships(&session), vec![3]);
    }

    #[test]
    fn next_and_prev_wrap_over_existing() {
        assert_eq!(neighbour(&[1, 3, 5], 1, true), 3);
        assert_eq!(neighbour(&[1, 3, 5], 5, true), 1);
        assert_eq!(neighbour(&[1, 3, 5], 1, false), 5);
        assert_eq!(neighbour(&[1, 3, 5], 3, false), 1);
        assert_eq!(neighbour(&[1], 1, true), 1);
        assert_eq!(neighbour(&[1, 3], 2, true), 3);
        assert_eq!(neighbour(&[1, 3], 2, false), 1);
    }

    #[test]
    fn last_toggles() {
        let mut d = Desktops::default();
        assert_eq!(d.previous, None);
        d.enter(3);
        assert_eq!((d.current, d.previous), (3, Some(1)));
        d.enter(1);
        assert_eq!((d.current, d.previous), (1, Some(3)));
        d.enter(1);
        assert_eq!((d.current, d.previous), (1, Some(3)));
    }

    #[test]
    fn strip_marks_active_and_waiting() {
        let status = HashMap::from([(3, Badge::Waiting), (1, Badge::Working)]);
        let items = strip(&[1, 3], 3, &status, false);
        let seen: Vec<_> = items
            .iter()
            .map(|i| (i.label.as_str(), i.active, i.badge))
            .collect();
        assert_eq!(
            seen,
            vec![
                ("1", false, Some(Badge::Working)),
                ("3", true, Some(Badge::Waiting))
            ]
        );
        assert_eq!(items[1].id, "3");
    }

    #[test]
    fn strip_includes_an_empty_current_desktop() {
        let items = strip(&[1], 2, &HashMap::new(), false);
        assert_eq!(
            items.iter().map(|i| i.label.as_str()).collect::<Vec<_>>(),
            ["1", "2"]
        );
        assert!(items.iter().all(|i| !i.dim));
    }

    #[test]
    fn strip_with_every_desktop_lists_all_nine_and_dims_the_empty_ones() {
        let items = strip(&[1, 4], 2, &HashMap::new(), true);
        assert_eq!(items.len(), 9);
        let lit: Vec<&str> = items
            .iter()
            .filter(|i| !i.dim)
            .map(|i| i.label.as_str())
            .collect();
        assert_eq!(lit, ["1", "2", "4"]);
        assert!(items[1].active);
    }

    #[test]
    fn every_desktop_is_off_unless_the_setting_says_so() {
        assert!(!every_desktop(&Value::Null));
        assert!(!every_desktop(&serde_json::json!({"allDesktops": false})));
        assert!(every_desktop(&serde_json::json!({"allDesktops": true})));
    }

    #[test]
    fn screen_ids_round_trip() {
        assert_eq!(screen_id(1), None);
        assert_eq!(screen_id(3).as_deref(), Some("maestria.desktops/3"));
        assert_eq!(desktop_of(None), Some(1));
        assert_eq!(desktop_of(Some("maestria.desktops/7")), Some(7));
        assert_eq!(desktop_of(Some("maestria.desktops/10")), None);
        assert_eq!(desktop_of(Some("outro/2")), None);
    }

    #[test]
    fn waiting_beats_working_per_desktop() {
        let claude = |screen: Option<&str>, status: &str, needs: bool| Session {
            kind: "claude".into(),
            status: status.into(),
            needs_you: needs,
            screen: screen.map(str::to_owned),
            ..Session::default()
        };
        let sessions = [
            claude(Some("maestria.desktops/2"), "working", false),
            claude(Some("maestria.desktops/2"), "waitingInput", true),
            claude(None, "tool", false),
            claude(None, "idle", false),
        ];
        let got = badges(&sessions);
        assert_eq!(got.get(&2), Some(&Badge::Waiting));
        assert_eq!(got.get(&1), Some(&Badge::Working));
        assert_eq!(occupied(&sessions), vec![1, 2]);
    }
}
