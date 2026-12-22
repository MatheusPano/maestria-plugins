use std::collections::HashMap;
use std::fmt;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HostError {
    pub code: i64,
    pub message: String,
}

impl HostError {
    pub const METHOD_NOT_FOUND: i64 = -32601;
    pub const INVALID_PARAMS: i64 = -32602;
    pub const INTERNAL: i64 = -32603;
    pub const FORBIDDEN: i64 = -32001;
    pub const UNAVAILABLE: i64 = -32002;

    pub fn new(code: i64, message: impl Into<String>) -> Self {
        HostError {
            code,
            message: message.into(),
        }
    }

    pub(crate) fn from_wire(error: &Value) -> Self {
        HostError {
            code: error
                .get("code")
                .and_then(Value::as_i64)
                .unwrap_or(Self::INTERNAL),
            message: error
                .get("message")
                .and_then(Value::as_str)
                .unwrap_or("erro sem mensagem")
                .to_owned(),
        }
    }

    pub(crate) fn closed() -> Self {
        HostError::new(Self::UNAVAILABLE, "a conexão com a Maestria fechou")
    }
}

impl fmt::Display for HostError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for HostError {}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct InitInfo {
    pub api_version: i64,
    pub maestria_version: String,
    pub capabilities: HashMap<String, i64>,
    pub plugin_id: String,
    pub plugin_dir: String,
    pub data_dir: String,
    pub permissions: Vec<String>,
    pub settings: Value,
}

impl InitInfo {
    pub(crate) fn from_params(params: &Value) -> Self {
        let text = |key: &str| {
            params
                .get(key)
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_owned()
        };
        let capabilities = params
            .as_object()
            .into_iter()
            .flatten()
            .filter(|(key, _)| key.as_str() != "apiVersion")
            .filter_map(|(key, value)| value.as_i64().map(|n| (key.clone(), n)))
            .collect();
        InitInfo {
            api_version: params
                .get("apiVersion")
                .and_then(Value::as_i64)
                .unwrap_or_default(),
            maestria_version: text("maestriaVersion"),
            capabilities,
            plugin_id: text("pluginId"),
            plugin_dir: text("pluginDir"),
            data_dir: text("dataDir"),
            permissions: params
                .get("permissions")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .filter_map(|p| p.as_str().map(str::to_owned))
                .collect(),
            settings: params.get("settings").cloned().unwrap_or_else(|| json!({})),
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct CommandCtx {
    pub command: String,
    pub args: Option<Value>,
    pub tab_id: Option<String>,
    pub cwd: String,
    pub folder: String,
    pub session_id: String,
    pub title: String,
}

impl CommandCtx {
    pub(crate) fn from_params(params: &Value) -> Self {
        let context = params.get("context").cloned().unwrap_or_default();
        let text = |key: &str| {
            context
                .get(key)
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_owned()
        };
        CommandCtx {
            command: params
                .get("command")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_owned(),
            args: params.get("args").filter(|a| !a.is_null()).cloned(),
            tab_id: context
                .get("tabId")
                .and_then(Value::as_str)
                .map(str::to_owned),
            cwd: text("cwd"),
            folder: text("folder"),
            session_id: text("sessionId"),
            title: text("title"),
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct ToolCall {
    pub tool: String,
    pub args: Value,
    pub tab_id: Option<String>,
    pub cwd: Option<String>,
}

impl ToolCall {
    pub(crate) fn from_params(params: &Value) -> Self {
        let text = |key: &str| params.get(key).and_then(Value::as_str).map(str::to_owned);
        ToolCall {
            tool: text("tool").unwrap_or_default(),
            args: params
                .get("args")
                .filter(|a| !a.is_null())
                .cloned()
                .unwrap_or_else(|| json!({})),
            tab_id: text("tabId"),
            cwd: text("cwd"),
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct ToolResult {
    pub content: Vec<Value>,
    pub is_error: bool,
}

impl ToolResult {
    pub fn text(text: impl Into<String>) -> Self {
        ToolResult {
            content: vec![json!({"type": "text", "text": text.into()})],
            is_error: false,
        }
    }

    pub fn json<T: Serialize + ?Sized>(value: &T) -> Self {
        match serde_json::to_string(value) {
            Ok(text) => ToolResult::text(text),
            Err(e) => ToolResult::error(e.to_string()),
        }
    }

    pub fn error(message: impl Into<String>) -> Self {
        ToolResult {
            is_error: true,
            ..ToolResult::text(message)
        }
    }

    pub fn to_value(&self) -> Value {
        let mut out = Map::new();
        out.insert("content".into(), Value::Array(self.content.clone()));
        if self.is_error {
            out.insert("isError".into(), Value::Bool(true));
        }
        Value::Object(out)
    }
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct ViewAction {
    pub view_id: String,
    pub action: String,
    pub values: Value,
}

impl ViewAction {
    pub(crate) fn from_params(params: &Value) -> Self {
        let text = |key: &str| {
            params
                .get(key)
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_owned()
        };
        ViewAction {
            view_id: text("viewId"),
            action: text("action"),
            values: params.get("values").cloned().unwrap_or_else(|| json!({})),
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Session {
    pub id: String,
    pub kind: String,
    pub title: String,
    pub cwd: Option<String>,
    pub folder: Option<String>,
    pub branch: Option<String>,
    pub status: String,
    pub status_label: Option<String>,
    pub needs_you: bool,
    pub session_id: Option<String>,
    pub done: bool,
    pub hibernated: bool,
    pub exited: bool,
    pub tint: Option<String>,
    pub prompt_suggestion: Option<String>,
    pub background_agents: i64,
    pub background_commands: bool,
    pub on_screen: bool,
    pub focused: bool,
    pub started_at: Option<String>,
    pub project: Option<String>,
    pub feature_or_hotfix: Option<String>,
    pub feature_or_hotfix_kind: Option<String>,
    pub workspaces: Vec<String>,
    pub launcher: Option<String>,
    pub owner: Option<String>,
    pub embedded: bool,
    pub tag: Option<String>,
    pub screen: Option<String>,
    pub screens: Vec<Option<String>>,
    pub activity: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub shell_of: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ScreenInfo {
    pub id: Option<String>,
    pub title: String,
    pub owner: Option<String>,
    pub current: bool,
    pub scoped: bool,
    pub folders: Option<Vec<String>>,
    pub tabs: Vec<String>,
    pub focused: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Badge {
    Waiting,
    Working,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct StripItem {
    pub id: String,
    pub label: String,
    pub active: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub badge: Option<Badge>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tooltip: Option<String>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub dim: bool,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Cursor {
    pub row: u32,
    pub col: u32,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct TermText {
    pub text: String,
    pub cursor: Cursor,
    pub rows: u32,
    pub cols: u32,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct AppAction {
    pub id: String,
    pub label: String,
    pub key: Option<String>,
    pub ui: bool,
    pub source: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct PickItem {
    pub value: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Dir {
    Left,
    Right,
    Up,
    Down,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Edge {
    Left,
    Right,
    Top,
    Bottom,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum How {
    Replace,
    Beside,
    Below,
    Auto,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct OpenClaude {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cwd: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub prompt: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub background: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub resume: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct OpenShell {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cwd: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub command: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub owned: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tag: Option<String>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub embedded: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub shell_of: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct TerminalWait {
    pub until: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tab_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub since: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub timeout_sec: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub context: Option<u32>,
}
