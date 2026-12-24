use tauri::Manager;
#[cfg(desktop)]
use tauri::menu::{Menu, MenuItem};
#[cfg(desktop)]
use tauri::tray::TrayIconBuilder;
use once_cell::sync::Lazy;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;
use std::time::Duration;
mod github;
mod platform;
mod sync;
mod workflows;

/// Cached notification access status so we don't re-poll it on every get_notifications() call.
static NOTIFICATION_ACCESS_GRANTED: AtomicBool = AtomicBool::new(false);

// Windows-only imports (Android builds must not compile Win32 code)
#[cfg(target_os = "windows")]
use windows::Win32::UI::WindowsAndMessaging::{
    AllowSetForegroundWindow, GetForegroundWindow, GetWindowRect, GetWindowLongPtrW, GWL_STYLE, WS_POPUP, WS_CAPTION,
};
#[cfg(target_os = "windows")]
use windows::Win32::UI::WindowsAndMessaging::{ASFW_ANY, SW_SHOWNORMAL};
#[cfg(target_os = "windows")]
use windows::Media::Control::{
    GlobalSystemMediaTransportControlsSessionManager,
    GlobalSystemMediaTransportControlsSession,
    GlobalSystemMediaTransportControlsSessionPlaybackStatus,
    GlobalSystemMediaTransportControlsSessionMediaProperties,
};
#[cfg(target_os = "windows")]
use windows::Media::MediaPlaybackAutoRepeatMode;
#[cfg(target_os = "windows")]
use windows::Foundation::AsyncStatus;
#[cfg(target_os = "windows")]
use windows::Win32::Media::Audio::{
    eRender, eConsole, eMultimedia,
    Endpoints::IAudioEndpointVolume,
    IMMDeviceEnumerator, IMMDevice, IMMDeviceCollection, MMDeviceEnumerator,
    IAudioSessionManager2, IAudioSessionEnumerator, IAudioSessionControl, IAudioSessionControl2,
    ISimpleAudioVolume, AudioSessionState,
    DEVICE_STATE_ACTIVE,
};
#[cfg(target_os = "windows")]
use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CoTaskMemFree, CLSCTX_ALL, COINIT_MULTITHREADED, STGM_READ};
#[cfg(target_os = "windows")]
use windows::Win32::System::Com::StructuredStorage::PropVariantToStringAlloc;
#[cfg(target_os = "windows")]
use windows::Win32::UI::Shell::PropertiesSystem::IPropertyStore;
#[cfg(target_os = "windows")]
use windows::Win32::UI::Shell::ShellExecuteW;
#[cfg(target_os = "windows")]
use windows::Win32::Devices::FunctionDiscovery::PKEY_Device_FriendlyName;
#[cfg(target_os = "windows")]
use windows::Win32::Devices::Display::{
    GetNumberOfPhysicalMonitorsFromHMONITOR, GetPhysicalMonitorsFromHMONITOR,
    GetMonitorBrightness, SetMonitorBrightness, DestroyPhysicalMonitor,
    PHYSICAL_MONITOR,
};
#[cfg(target_os = "windows")]
use windows::Win32::Graphics::Gdi::{
    GetMonitorInfoW, MonitorFromPoint, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTOPRIMARY,
};
#[cfg(target_os = "windows")]
use windows::core::{HSTRING, Interface};
#[cfg(target_os = "windows")]
use windows::Foundation::TypedEventHandler;
#[cfg(target_os = "windows")]
use windows::Storage::Streams::{DataReader, InputStreamOptions};
#[cfg(target_os = "windows")]
use windows::UI::Notifications::Management::{UserNotificationListener, UserNotificationListenerAccessStatus};
#[cfg(target_os = "windows")]
use windows::UI::Notifications::{UserNotification, UserNotificationChangedEventArgs, UserNotificationChangedKind};

#[cfg(target_os = "windows")]
use brightness::blocking::Brightness;


// =============================================================================
// Media Session Types
// =============================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MediaInfo {
    pub title: String,
    pub artist: String,
    pub album: Option<String>,
    pub is_playing: bool,
    pub app_name: Option<String>,
}

// =============================================================================
// Volume Types
// =============================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VolumeInfo {
    pub level: u32,      // 0-100
    pub is_muted: bool,
}

// =============================================================================
// Audio Device Types
// =============================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AudioDevice {
    pub id: String,
    pub name: String,
    pub is_default: bool,
}

// =============================================================================
// Audio Session Types (Per-App Volume)
// =============================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AudioSession {
    pub session_id: String,      // Unique session identifier
    pub app_name: String,        // Display name of the app
    pub process_id: u32,         // Windows process ID
    pub volume: f32,             // 0.0 - 1.0
    pub is_muted: bool,
    pub is_active: bool,         // Whether session is currently playing audio
}

// =============================================================================
// Notification Types
// =============================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SystemNotification {
    pub id: u32,
    pub app_name: String,
    pub title: String,
    pub body: String,
    pub timestamp: u64,          // Unix timestamp in milliseconds
    pub aumid: Option<String>,   // App User Model ID for activation after Windows dismissal
}

// =============================================================================
// Battery Types
// =============================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BatteryInfo {
    pub percent: u32,           // 0-100
    pub is_charging: bool,
    pub is_battery_saver: bool,
    pub has_battery: bool,      // false on desktops without a battery
}

// =============================================================================
// Settings Persistence Types
// =============================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AppearanceSettingsData {
    #[serde(default = "default_mode")]
    pub mode: String,
    #[serde(default = "default_opacity")]
    pub opacity: u32,
    #[serde(default = "default_accent_color")]
    pub accent_color: String,
    #[serde(default = "default_true")]
    pub use_album_accent: bool,
    /// Pill surface texture: glass | matte | grain | titanium | carbon | aurora | neon
    #[serde(default = "default_material")]
    pub material: String,
    /// Show the animated robot mascot in the collapsed pill
    #[serde(default = "default_true")]
    pub mascot: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MotionSettingsData {
    #[serde(default = "default_animation_speed")]
    pub animation_speed: f64,
    #[serde(default = "default_reduced_motion")]
    pub reduced_motion_override: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BehaviorSettingsData {
    #[serde(default)]
    pub launch_at_startup: bool,
    #[serde(default)]
    pub pause_other_sessions: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TimerSettingsData {
    #[serde(default)]
    pub last_custom_label: String,
    #[serde(default = "default_custom_minutes")]
    pub last_custom_minutes: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LayoutVisibleTabsData {
    #[serde(default = "default_true")]
    pub timer: bool,
    #[serde(default = "default_true")]
    pub media: bool,
    #[serde(default = "default_true")]
    pub notifications: bool,
    #[serde(default = "default_true")]
    pub settings: bool,
    #[serde(default = "default_true")]
    pub prism: bool,
    #[serde(default = "default_true")]
    pub productivity: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LayoutIdleIndicatorsData {
    #[serde(default = "default_true")]
    pub media: bool,
    #[serde(default = "default_true")]
    pub battery: bool,
    #[serde(default = "default_true")]
    pub notifications: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LayoutSettingsData {
    #[serde(default)]
    pub visible_tabs: LayoutVisibleTabsData,
    #[serde(default)]
    pub idle_indicators: LayoutIdleIndicatorsData,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AppSettings {
    #[serde(default)]
    pub appearance: AppearanceSettingsData,
    #[serde(default)]
    pub motion: MotionSettingsData,
    #[serde(default)]
    pub behavior: BehaviorSettingsData,
    #[serde(default)]
    pub timer: TimerSettingsData,
    #[serde(default)]
    pub layout: LayoutSettingsData,
}

fn default_mode() -> String { "island".to_string() }
fn default_opacity() -> u32 { 94 }
fn default_accent_color() -> String { "#EB0028".to_string() }
fn default_animation_speed() -> f64 { 1.0 }
fn default_reduced_motion() -> String { "system".to_string() }
fn default_custom_minutes() -> u32 { 25 }
fn default_true() -> bool { true }
fn default_material() -> String { "glass".to_string() }

impl Default for AppearanceSettingsData {
    fn default() -> Self {
        Self {
            mode: default_mode(),
            opacity: default_opacity(),
            accent_color: default_accent_color(),
            use_album_accent: true,
            material: default_material(),
            mascot: true,
        }
    }
}
impl Default for MotionSettingsData {
    fn default() -> Self {
        Self { animation_speed: default_animation_speed(), reduced_motion_override: default_reduced_motion() }
    }
}
impl Default for BehaviorSettingsData {
    fn default() -> Self {
        Self { launch_at_startup: false, pause_other_sessions: false }
    }
}
impl Default for TimerSettingsData {
    fn default() -> Self {
        Self { last_custom_label: String::new(), last_custom_minutes: default_custom_minutes() }
    }
}
impl Default for LayoutVisibleTabsData {
    fn default() -> Self {
        Self {
            timer: true,
            media: true,
            notifications: true,
            settings: true,
            prism: true,
            productivity: true,
        }
    }
}
impl Default for LayoutIdleIndicatorsData {
    fn default() -> Self {
        Self { media: true, battery: true, notifications: true }
    }
}
impl Default for LayoutSettingsData {
    fn default() -> Self {
        Self {
            visible_tabs: LayoutVisibleTabsData::default(),
            idle_indicators: LayoutIdleIndicatorsData::default(),
        }
    }
}
impl Default for AppSettings {
    fn default() -> Self {
        Self {
            appearance: AppearanceSettingsData::default(),
            motion: MotionSettingsData::default(),
            behavior: BehaviorSettingsData::default(),
            timer: TimerSettingsData::default(),
            layout: LayoutSettingsData::default(),
        }
    }
}

fn settings_path() -> std::path::PathBuf {
    let app_data = std::env::var("APPDATA").unwrap_or_else(|_| ".".to_string());
    // Folder keeps the original "PILLAR" name after the GEE rename so existing
    // settings are still found.
    std::path::Path::new(&app_data).join("PILLAR").join("settings.json")
}

#[tauri::command]
fn load_settings() -> Result<AppSettings, String> {
    let path = settings_path();
    if !path.exists() {
        return Ok(AppSettings::default());
    }
    let content = std::fs::read_to_string(&path).map_err(|e| e.to_string())?;
    match serde_json::from_str::<AppSettings>(&content) {
        Ok(settings) => Ok(settings),
        Err(e) => {
            // Preserve the corrupt file for diagnostics instead of silently
            // resetting on top of it; degrade to defaults so the UI still loads.
            let backup = path.with_extension("json.corrupt");
            eprintln!(
                "[PILLAR] settings.json is corrupt ({e}); preserved as {} and loading defaults",
                backup.display()
            );
            let _ = std::fs::rename(&path, &backup);
            Ok(AppSettings::default())
        }
    }
}

#[tauri::command]
fn save_settings(settings: AppSettings) -> Result<(), String> {
    let path = settings_path();
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let json = serde_json::to_string_pretty(&settings).map_err(|e| e.to_string())?;
    // Write-then-rename so a crash mid-write can never truncate settings.json
    // (fs::rename replaces the destination atomically, incl. on Windows).
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, json).map_err(|e| e.to_string())?;
    if let Err(e) = std::fs::rename(&tmp, &path) {
        let _ = std::fs::remove_file(&tmp);
        return Err(e.to_string());
    }
    Ok(())
}

// =============================================================================
// Accent Color Extraction Types
// =============================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AccentColorResult {
    pub r: u8,
    pub g: u8,
    pub b: u8,
}

// =============================================================================
// Media Timeline & Playback Info Types
// =============================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MediaTimeline {
    pub position_ms: u64,
    pub duration_ms: u64,
    pub can_seek: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MediaPlaybackInfo {
    pub repeat_mode: String,
    pub is_shuffle: bool,
}

// =============================================================================
// Prism AI Types
// =============================================================================

static HTTP_CLIENT: Lazy<Client> = Lazy::new(|| {
    Client::builder()
        .timeout(Duration::from_secs(15))
        .build()
        .expect("failed to build HTTP client")
});

const PRISM_MODEL: &str = "openai/gpt-oss-20b";
const PRISM_MAX_TOKENS: u32 = 320;
const PRISM_TEMPERATURE: f32 = 0.2;
const MAX_MESSAGE_CHARS: usize = 1600;
/// Token budget when GitHub tools are in play (gpt-oss reasons before answering).
const PRISM_TOOL_MAX_TOKENS: u32 = 900;
/// Max model round-trips per message when it is calling GitHub read tools.
const PRISM_MAX_TOOL_ROUNDS: usize = 5;
const MAX_CONTEXT_BLOCKS: usize = 8;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrismChatRequest {
    pub user_message: String,
    pub conversation: Vec<PrismConversationMessage>,
    pub context_blocks: Vec<PrismContextBlock>,
    pub allow_actions: bool,
}

#[derive(Debug, Clone, Deserialize)]
pub struct PrismConversationMessage {
    pub role: String,
    pub content: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct PrismContextBlock {
    pub kind: String,
    pub content: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PrismAction {
    #[serde(default)]
    pub id: Option<String>,
    #[serde(rename = "type")]
    pub action_type: String,
    #[serde(default)]
    pub label: Option<String>,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub args: Option<serde_json::Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub confidence: Option<f32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PrismUsage {
    pub prompt_tokens: u32,
    pub completion_tokens: u32,
    pub total_tokens: u32,
}

#[derive(Debug, Serialize)]
pub struct PrismChatResponse {
    pub reply: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub actions: Option<Vec<PrismAction>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub usage: Option<PrismUsage>,
}


#[derive(Debug, Deserialize)]
struct GroqChatResponse {
    choices: Vec<GroqChoice>,
    #[serde(default)]
    usage: Option<GroqUsage>,
}

#[derive(Debug, Deserialize)]
struct GroqChoice {
    message: GroqChoiceMessage,
}

#[derive(Debug, Deserialize)]
struct GroqChoiceMessage {
    content: Option<String>,
    #[serde(default)]
    tool_calls: Option<Vec<serde_json::Value>>,
}

#[derive(Debug, Deserialize)]
struct GroqUsage {
    #[serde(default)]
    prompt_tokens: u32,
    #[serde(default)]
    completion_tokens: u32,
    #[serde(default)]
    total_tokens: u32,
}

#[derive(Debug, Deserialize)]
struct PrismModelOutput {
    reply: String,
    #[serde(default)]
    actions: Option<Vec<PrismAction>>,
}

fn truncate_chars(value: &str, max_chars: usize) -> String {
    value.chars().take(max_chars).collect()
}

fn normalize_role(role: &str) -> &str {
    let lower = role.trim().to_lowercase();
    if lower == "assistant" {
        "assistant"
    } else {
        "user"
    }
}

fn extract_json_candidate(text: &str) -> Option<String> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return None;
    }

    if serde_json::from_str::<PrismModelOutput>(trimmed).is_ok() {
        return Some(trimmed.to_string());
    }

    let start = trimmed.find('{')?;
    let end = trimmed.rfind('}')?;
    if end <= start {
        return None;
    }
    Some(trimmed[start..=end].to_string())
}

fn is_supported_action_type(action_type: &str) -> bool {
    matches!(
        action_type,
        "start_timer"
            | "pause_timer"
            | "resume_timer"
            | "stop_timer"
            | "set_volume"
            | "toggle_mute"
            | "set_brightness"
            | "media_play_pause"
            | "media_next"
            | "media_previous"
    )
}

fn parse_model_output(raw_content: &str, allow_actions: bool) -> (String, Option<Vec<PrismAction>>) {
    let fallback = raw_content.trim();
    let Some(candidate) = extract_json_candidate(fallback) else {
        return (fallback.to_string(), None);
    };

    let parsed = serde_json::from_str::<PrismModelOutput>(&candidate);
    let Ok(parsed_output) = parsed else {
        return (fallback.to_string(), None);
    };

    let reply = if parsed_output.reply.trim().is_empty() {
        fallback.to_string()
    } else {
        parsed_output.reply.trim().to_string()
    };

    if !allow_actions {
        return (reply, None);
    }

    let actions = parsed_output.actions.map(|items| {
        items
            .into_iter()
            .filter_map(|mut action| {
                if !is_supported_action_type(&action.action_type) {
                    return None;
                }
                if let Some(args) = &action.args {
                    if !args.is_object() {
                        action.args = None;
                    }
                }
                Some(action)
            })
            .take(5)
            .collect::<Vec<_>>()
    });

    (reply, actions.filter(|items| !items.is_empty()))
}

fn groq_message(role: &str, content: impl Into<String>) -> serde_json::Value {
    serde_json::json!({ "role": role, "content": content.into() })
}

/// Parses Groq's "Please try again in 6.87s" / "in 449.99ms" hint from a 429 body.
fn groq_retry_after(body: &str) -> Option<Duration> {
    let rest = &body[body.find("try again in ")? + "try again in ".len()..];
    let number: String = rest.chars().take_while(|c| c.is_ascii_digit() || *c == '.').collect();
    let value: f64 = number.parse().ok()?;
    let unit = &rest[number.len()..];
    let secs = if unit.starts_with("ms") { value / 1000.0 } else { value };
    Some(Duration::from_secs_f64(secs.max(0.0)))
}

async fn call_groq(api_key: &str, payload: &serde_json::Value) -> Result<GroqChatResponse, String> {
    match call_groq_once(api_key, payload).await {
        // Free-tier tokens-per-minute limit: wait it out once if the wait is short.
        Err((429, body)) => match groq_retry_after(&body).filter(|d| *d <= Duration::from_secs(12)) {
            Some(wait) => {
                let wait = wait + Duration::from_millis(250);
                let _ = tauri::async_runtime::spawn_blocking(move || thread::sleep(wait)).await;
                call_groq_once(api_key, payload).await.map_err(|(_, e)| e)
            }
            None => Err("Groq rate limit reached (free tier: 8k tokens/min). Wait a minute and try again.".to_string()),
        },
        other => other.map_err(|(_, e)| e),
    }
}

async fn call_groq_once(
    api_key: &str,
    payload: &serde_json::Value,
) -> Result<GroqChatResponse, (u16, String)> {
    let response = HTTP_CLIENT
        .post("https://api.groq.com/openai/v1/chat/completions")
        .bearer_auth(api_key)
        .json(payload)
        .send()
        .await
        .map_err(|e| (0, format!("Failed to call Groq API: {e}")))?;

    if !response.status().is_success() {
        let status = response.status().as_u16();
        let body = response.text().await.unwrap_or_default();
        if status == 429 {
            return Err((status, body));
        }
        return Err((
            status,
            format!("Groq API error ({status}): {}", truncate_chars(&body, 260)),
        ));
    }

    response
        .json::<GroqChatResponse>()
        .await
        .map_err(|e| (0, format!("Invalid Groq response payload: {e}")))
}

const PRISM_BASE_PROMPT: &str = "You are Prism AI for the GEE desktop app. Use concise, actionable responses. You receive selective app context blocks.";

const PRISM_GITHUB_PROMPT_WRITE: &str = " You have GitHub tools for the user's signed-in account. Call the read tools to look things up instead of guessing; if the repo is unclear, call github_list_repos first. Repos are written owner/name. Write tools (create issue, comment, close/reopen, merge, create repo, star) do NOT run immediately: they are queued for the user to approve with a button. After calling one, tell the user what you queued and that they need to approve it; never claim it is done. To put GitHub issues on the user's task list use github_issues_to_tasks in ONE call with any repo/milestone/labels filters (do not list issues or milestones first); for custom tasks use add_tasks, linking repo and number when the task is about an issue or PR. Tasks are added immediately, no approval needed.";

const PRISM_GITHUB_PROMPT_READ_ONLY: &str = " You have read-only GitHub tools for the user's signed-in account. Call them to look things up instead of guessing; if the repo is unclear, call github_list_repos first. Repos are written owner/name. GitHub changes are disabled because Actions are off: if asked to change something, tell the user to switch Actions on in the Prism panel and ask again.";

#[tauri::command]
async fn prism_chat(request: PrismChatRequest) -> Result<PrismChatResponse, String> {
    // Runtime env var only. Never bake the key into the binary via option_env! —
    // embedded literals are trivially recoverable from a distributed .exe.
    let api_key: String = std::env::var("GROQ_API_KEY")
        .ok()
        .map(|k| k.trim().to_string())
        .filter(|k| !k.is_empty())
        .ok_or_else(|| "GROQ_API_KEY is not set. Set it before running GEE.".to_string())?;

    let user_message = truncate_chars(request.user_message.trim(), MAX_MESSAGE_CHARS);
    if user_message.is_empty() {
        return Err("userMessage cannot be empty.".to_string());
    }

    // Only send GitHub tool schemas when the chat is about GitHub (the current
    // message or the last couple of turns, so follow-ups like "close the second one" work).
    let use_github = github::is_github_topic(&user_message)
        || request
            .conversation
            .iter()
            .rev()
            .take(4)
            .any(|item| github::is_github_topic(&item.content));

    let mut system_prompt = String::from(PRISM_BASE_PROMPT);
    if use_github {
        // With tools attached, a "return JSON" instruction makes gpt-oss invent a
        // `reply`/`JSON` tool call, so GitHub turns answer in plain text instead.
        system_prompt.push_str(" Answer in plain text (no JSON, no markdown tables). Only call the tools listed.");
    } else if request.allow_actions {
        system_prompt.push_str(" Return strict JSON with keys: reply (string), actions (array, optional). Allowed action types: start_timer, pause_timer, resume_timer, stop_timer, set_volume, toggle_mute, set_brightness, media_play_pause, media_next, media_previous. Every action may include: id, label, description, args (object). Never include unsupported action types.");
    } else {
        system_prompt.push_str(" Return strict JSON with key: reply (string). Do not include actions.");
    }
    if use_github {
        system_prompt.push_str(if request.allow_actions {
            PRISM_GITHUB_PROMPT_WRITE
        } else {
            PRISM_GITHUB_PROMPT_READ_ONLY
        });
    }

    let mut messages: Vec<serde_json::Value> = vec![groq_message("system", system_prompt)];

    let context_summary = request
        .context_blocks
        .into_iter()
        .take(MAX_CONTEXT_BLOCKS)
        .map(|block| {
            let kind = truncate_chars(block.kind.trim(), 32);
            let content = truncate_chars(block.content.trim(), 400);
            format!("{kind}: {content}")
        })
        .collect::<Vec<_>>()
        .join("\n");

    // GitHub turns resend the whole prompt every tool round against an 8k
    // tokens/minute budget, so skip device context and keep only recent history.
    if !context_summary.trim().is_empty() && !use_github {
        messages.push(groq_message("user", format!("PILLAR_CONTEXT\n{}", context_summary)));
    }

    let history_len = if use_github { 4 } else { 12 };
    let skip = request.conversation.len().saturating_sub(history_len);
    for item in request.conversation.into_iter().skip(skip) {
        let content = truncate_chars(item.content.trim(), MAX_MESSAGE_CHARS);
        if content.is_empty() {
            continue;
        }
        messages.push(groq_message(normalize_role(&item.role), content));
    }

    messages.push(groq_message("user", user_message));

    // Write tools are always offered so the model can explain the Actions toggle;
    // when Actions are off the call is refused below and never queued.
    let tools = if use_github {
        let mut defs = github::tool_definitions(true);
        defs.extend(github::task_tool_definitions());
        defs
    } else {
        Vec::new()
    };
    let max_tokens = if use_github { PRISM_TOOL_MAX_TOKENS } else { PRISM_MAX_TOKENS };

    let mut github_actions: Vec<PrismAction> = Vec::new();
    let mut task_actions: Vec<PrismAction> = Vec::new();
    let mut usage_total: Option<PrismUsage> = None;
    let mut raw_reply = String::new();
    let request_stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or_default();

    for round in 0..PRISM_MAX_TOOL_ROUNDS {
        let mut payload = serde_json::json!({
            "model": PRISM_MODEL,
            "messages": messages,
            "temperature": PRISM_TEMPERATURE,
            "max_tokens": max_tokens,
        });
        // On the last round, withhold tools so the model has to answer.
        if !tools.is_empty() && round + 1 < PRISM_MAX_TOOL_ROUNDS {
            payload["tools"] = serde_json::Value::Array(tools.clone());
            payload["tool_choice"] = serde_json::json!("auto");
        }
        if use_github {
            // gpt-oss spends most of its tokens reasoning; low is plenty for tool routing.
            payload["reasoning_effort"] = serde_json::json!("low");
        }

        let attempt = match call_groq(&api_key, &payload).await {
            // The model emitted a malformed or made-up tool call. Retry this round
            // once without tools so it has to answer in text.
            Err(e) if e.contains("tool_use_failed") && payload.get("tools").is_some() => {
                if let Some(obj) = payload.as_object_mut() {
                    obj.remove("tools");
                    obj.remove("tool_choice");
                }
                call_groq(&api_key, &payload).await
            }
            other => other,
        };
        let response_payload = match attempt {
            Ok(value) => value,
            // Work already done (tasks gathered, changes queued) still goes through;
            // only the model's closing sentence is lost.
            Err(_) if !task_actions.is_empty() || !github_actions.is_empty() => break,
            Err(e) => return Err(e),
        };

        if let Some(value) = response_payload.usage {
            let total = usage_total.get_or_insert(PrismUsage {
                prompt_tokens: 0,
                completion_tokens: 0,
                total_tokens: 0,
            });
            total.prompt_tokens += value.prompt_tokens;
            total.completion_tokens += value.completion_tokens;
            total.total_tokens += value.total_tokens;
        }

        let Some(choice) = response_payload.choices.into_iter().next() else {
            break;
        };
        let tool_calls = choice.message.tool_calls.unwrap_or_default();

        if tool_calls.is_empty() {
            raw_reply = choice.message.content.unwrap_or_default();
            break;
        }

        messages.push(serde_json::json!({
            "role": "assistant",
            "content": choice.message.content.unwrap_or_default(),
            "tool_calls": tool_calls,
        }));

        for (index, call) in tool_calls.iter().enumerate() {
            let call_id = call.get("id").and_then(|v| v.as_str()).unwrap_or_default().to_string();
            let function = call.get("function").cloned().unwrap_or_default();
            let name = function.get("name").and_then(|v| v.as_str()).unwrap_or_default().to_string();
            let mut args: serde_json::Value = function
                .get("arguments")
                .and_then(|v| v.as_str())
                .and_then(|raw| serde_json::from_str(raw).ok())
                .unwrap_or_else(|| serde_json::json!({}));
            if name.starts_with("github_") || name == "add_tasks" {
                github::normalize_repo_args(&mut args).await;
            }

            let result = if github::is_task_tool(&name) {
                if !request.allow_actions {
                    "Not allowed: the 'Actions' toggle in the Prism panel is off, so tasks can't be added. Tell the user to switch Prism's Actions toggle on and ask again.".to_string()
                } else {
                    match github::plan_tasks(&name, &args).await {
                        Ok((tasks, summary)) => {
                            let room = github::MAX_TASKS_PER_REPLY.saturating_sub(task_actions.len());
                            let added = tasks.len().min(room);
                            for (task_index, task) in tasks.into_iter().take(room).enumerate() {
                                task_actions.push(PrismAction {
                                    id: Some(format!("task-{request_stamp}-{round}-{index}-{task_index}")),
                                    action_type: "add_task".to_string(),
                                    label: Some(task.title.clone()),
                                    description: None,
                                    args: Some(task.to_args()),
                                    confidence: Some(1.0),
                                });
                            }
                            if added == 0 {
                                summary
                            } else {
                                format!("Added to the user's Pillar task list (tasks already in the list are skipped automatically): {summary}")
                            }
                        }
                        Err(e) => format!("Error: {e}"),
                    }
                }
            } else if !name.starts_with("github_") {
                format!("Error: unknown tool {name}.")
            } else if github::is_write_tool(&name) {
                if !request.allow_actions {
                    "Not allowed: the 'Actions' toggle in the Prism panel is off, so GitHub changes are disabled. Tell the user to switch Prism's Actions toggle on and ask again (this is not GitHub Actions).".to_string()
                } else if github_actions.len() >= 5 {
                    "Not queued: too many pending GitHub changes in one reply.".to_string()
                } else {
                    match github::plan_write(&name, &args) {
                        Ok(planned) => {
                            let summary = planned.description.clone();
                            github_actions.push(PrismAction {
                                id: Some(format!("gh-{request_stamp}-{round}-{index}")),
                                action_type: name.clone(),
                                label: Some(planned.label),
                                description: Some(planned.description),
                                args: Some(planned.args),
                                confidence: Some(1.0),
                            });
                            format!("Queued for the user's approval (NOT executed yet): {summary}")
                        }
                        Err(e) => format!("Error: {e}"),
                    }
                }
            } else {
                match github::run_read_tool(&name, &args).await {
                    Ok(output) => output,
                    Err(e) => format!("Error: {e}"),
                }
            };

            messages.push(serde_json::json!({
                "role": "tool",
                "tool_call_id": call_id,
                "content": result,
            }));
        }
    }

    let (mut reply, actions) = parse_model_output(&raw_reply, request.allow_actions);
    if reply.trim().is_empty() {
        if github_actions.is_empty() && task_actions.is_empty() {
            return Err("Model returned an empty reply.".to_string());
        }
        reply = if github_actions.is_empty() {
            format!("Added {} task(s) to your list.", task_actions.len())
        } else {
            "I've queued the GitHub changes below. Approve them to run.".to_string()
        };
    }

    let mut all_actions = actions.unwrap_or_default();
    all_actions.extend(task_actions);
    all_actions.extend(github_actions);
    let actions = (!all_actions.is_empty()).then_some(all_actions);

    Ok(PrismChatResponse { reply, actions, usage: usage_total })
}

/// Opens a GitHub link (e.g. from a task chip) in the default browser.
/// Restricted to https://github.com/ URLs so the webview can't launch arbitrary targets.
#[tauri::command]
fn open_external_url(url: String) -> Result<(), String> {
    let url = url.trim();
    let allowed = url.starts_with("https://github.com/")
        && url.len() <= 300
        && url
            .chars()
            .all(|c| c.is_ascii_graphic() && !matches!(c, '"' | '\\' | '<' | '>' | '^' | '|' | '`'));
    if !allowed {
        return Err("Only https://github.com/ links can be opened.".to_string());
    }
    #[cfg(target_os = "windows")]
    {
        let result = unsafe {
            ShellExecuteW(
                None,
                &HSTRING::from("open"),
                &HSTRING::from(url),
                None,
                None,
                SW_SHOWNORMAL,
            )
        };
        if result.0 as isize <= 32 {
            return Err(format!(
                "Could not open link (ShellExecute returned {})",
                result.0 as isize
            ));
        }
        Ok(())
    }
    #[cfg(not(target_os = "windows"))]
    {
        Err("Opening links is only supported on Windows.".to_string())
    }
}

/// Runs a GitHub change the user explicitly approved in the Prism panel.
#[tauri::command]
async fn github_execute_action(action: PrismAction) -> Result<String, String> {
    if !github::is_write_tool(&action.action_type) {
        return Err(format!("Not a GitHub action: {}", action.action_type));
    }
    let args = action.args.unwrap_or_else(|| serde_json::json!({}));
    github::execute_write(&action.action_type, &args).await
}

// =============================================================================
// Async Helpers - Poll Windows IAsyncOperation until complete
// =============================================================================

/// Max iterations for polling Windows async operations.
/// 30 iterations * 5ms = 150ms max block per operation (down from 100 * 10ms = 1s).
const POLL_MAX_ITERS: usize = 30;
const POLL_SLEEP_MS: u64 = 5;

/// Ensure COM is initialized on the current thread (multithreaded apartment).
/// Required because blocking commands run on runtime worker threads (not the
/// COM-initialized main thread). Safe to call repeatedly; a different existing
/// apartment mode (RPC_E_CHANGED_MODE) is ignored.
#[cfg(target_os = "windows")]
fn ensure_com_initialized() {
    unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
    }
}

#[cfg(not(target_os = "windows"))]
fn ensure_com_initialized() {}

#[cfg(target_os = "windows")]
fn poll_session_manager() -> Result<GlobalSystemMediaTransportControlsSessionManager, String> {
    ensure_com_initialized();
    let op = GlobalSystemMediaTransportControlsSessionManager::RequestAsync()
        .map_err(|e| format!("Failed to request session manager: {}", e))?;

    for _ in 0..POLL_MAX_ITERS {
        let status = op.Status().map_err(|e| format!("Failed to get status: {}", e))?;
        if status == AsyncStatus::Completed {
            return op.GetResults().map_err(|e| format!("Failed to get results: {}", e));
        }
        if status == AsyncStatus::Error {
            return Err("Async operation failed".to_string());
        }
        thread::sleep(Duration::from_millis(POLL_SLEEP_MS));
    }
    Err("Timeout waiting for session manager".to_string())
}

#[cfg(target_os = "windows")]
fn poll_media_properties(session: &GlobalSystemMediaTransportControlsSession)
    -> Result<GlobalSystemMediaTransportControlsSessionMediaProperties, String>
{
    let op = session.TryGetMediaPropertiesAsync()
        .map_err(|e| format!("Failed to request media properties: {}", e))?;

    for _ in 0..POLL_MAX_ITERS {
        let status = op.Status().map_err(|e| format!("Failed to get status: {}", e))?;
        if status == AsyncStatus::Completed {
            return op.GetResults().map_err(|e| format!("Failed to get results: {}", e));
        }
        if status == AsyncStatus::Error {
            return Err("Async operation failed".to_string());
        }
        thread::sleep(Duration::from_millis(POLL_SLEEP_MS));
    }
    Err("Timeout waiting for media properties".to_string())
}

#[cfg(target_os = "windows")]
fn poll_bool_op(op: windows::Foundation::IAsyncOperation<bool>) -> Result<bool, String> {
    for _ in 0..POLL_MAX_ITERS {
        let status = op.Status().map_err(|e| format!("Failed to get status: {}", e))?;
        if status == AsyncStatus::Completed {
            return op.GetResults().map_err(|e| format!("Failed to get results: {}", e));
        }
        if status == AsyncStatus::Error {
            return Err("Async operation failed".to_string());
        }
        thread::sleep(Duration::from_millis(POLL_SLEEP_MS));
    }
    Err("Timeout waiting for operation".to_string())
}

/// Set click-through mode for the window
/// When enabled, mouse events pass through the window to apps behind it
#[cfg(desktop)]
#[tauri::command]
fn set_click_through(window: tauri::Window, ignore: bool) -> Result<(), String> {
    window
        .set_ignore_cursor_events(ignore)
        .map_err(|e| format!("Failed to set click-through: {}", e))
}

#[cfg(not(desktop))]
#[tauri::command]
fn set_click_through(_window: tauri::Window, _ignore: bool) -> Result<(), String> {
    Err("Click-through not supported on mobile".to_string())
}

/// Resize window to specified dimensions
#[cfg(desktop)]
#[tauri::command]
fn resize_window(window: tauri::Window, width: f64, height: f64) -> Result<(), String> {
    if width <= 0.0 || height <= 0.0 {
        return Err("Invalid dimensions".to_string());
    }
    window
        .set_size(tauri::Size::Logical(tauri::LogicalSize { width, height }))
        .map_err(|e| format!("Failed to resize: {}", e))
}

#[cfg(not(desktop))]
#[tauri::command]
fn resize_window(_window: tauri::Window, _width: f64, _height: f64) -> Result<(), String> {
    Err("Window resize not supported on mobile".to_string())
}

/// Position window at top-center of primary monitor
#[cfg(desktop)]
#[tauri::command]
fn position_window(window: tauri::Window) -> Result<(), String> {
    let monitor = window
        .primary_monitor()
        .map_err(|e| format!("Failed to get monitor: {}", e))?
        .ok_or_else(|| "No primary monitor found".to_string())?;
    
    let monitor_size = monitor.size();
    let scale_factor = monitor.scale_factor();
    let window_size = window
        .outer_size()
        .map_err(|e| format!("Failed to get window size: {}", e))?;
    
    let w = window_size.width as f64 / scale_factor;
    let x = (monitor_size.width as f64 / scale_factor) / 2.0 - w / 2.0;
    
    window
        .set_position(tauri::Position::Logical(tauri::LogicalPosition { x, y: 0.0 }))
        .map_err(|e| format!("Failed to position: {}", e))
}

#[cfg(not(desktop))]
#[tauri::command]
fn position_window(_window: tauri::Window) -> Result<(), String> {
    Err("Window positioning not supported on mobile".to_string())
}

/// Check if the foreground window is "content" fullscreen (video/game), not just window fullscreen.
/// We want: YouTube/Netflix video fullscreen, games → true.
/// We don't want: browser F11 fullscreen, any app maximized/fullscreen → false.
/// Uses window style: WS_POPUP or borderless (no caption) = content fullscreen; normal caption = window fullscreen.
#[cfg(target_os = "windows")]
#[tauri::command(async)]
fn is_foreground_fullscreen() -> Result<bool, String> {
    unsafe {
        // Get foreground window handle
        let hwnd = GetForegroundWindow();
        if hwnd.0.is_null() {
            return Ok(false);
        }

        // Get window rectangle
        let mut rect = windows::Win32::Foundation::RECT::default();
        if GetWindowRect(hwnd, &mut rect).is_err() {
            return Ok(false);
        }

        let w = rect.right - rect.left;
        let h = rect.bottom - rect.top;

        // Compare against the primary monitor (where the pill lives)
        let origin = windows::Win32::Foundation::POINT { x: 0, y: 0 };
        let hmonitor = MonitorFromPoint(origin, MONITOR_DEFAULTTOPRIMARY);
        if hmonitor.is_invalid() {
            return Ok(false);
        }

        let mut info = MONITORINFO::default();
        info.cbSize = std::mem::size_of::<MONITORINFO>() as u32;
        if !GetMonitorInfoW(hmonitor, &mut info).as_bool() {
            return Ok(false);
        }
        let mon_w = info.rcMonitor.right - info.rcMonitor.left;
        let mon_h = info.rcMonitor.bottom - info.rcMonitor.top;

        // Must cover 90%+ of monitor to be considered fullscreen at all
        let threshold_w = (mon_w * 90) / 100;
        let threshold_h = (mon_h * 90) / 100;
        if w < threshold_w || h < threshold_h {
            return Ok(false);
        }

        // Distinguish content fullscreen (video/game) from window fullscreen (browser F11, app maximized).
        // Content fullscreen: WS_POPUP (games, many video players) or borderless (no WS_CAPTION).
        // Window fullscreen: normal window with caption (browser F11, VS Code fullscreen, etc.).
        let style = GetWindowLongPtrW(hwnd, GWL_STYLE);
        if style == 0 {
            return Ok(false);
        }
        let style = style as u32;

        let is_popup = (style & WS_POPUP.0) != 0;
        let has_caption = (style & WS_CAPTION.0) != 0;

        // Content fullscreen: popup style (common for games/video) or borderless (no title bar)
        let content_fullscreen = is_popup || !has_caption;
        Ok(content_fullscreen)
    }
}

#[cfg(not(target_os = "windows"))]
#[tauri::command(async)]
fn is_foreground_fullscreen() -> Result<bool, String> {
    Ok(false)
}

/// Foreground-app context for Prism. Carries ONLY the active window's title and
/// executable name — no screenshots, no content scraping, nothing persisted.
#[derive(serde::Serialize, Default)]
struct ForegroundApp {
    title: String,
    #[serde(rename = "processName")]
    process_name: String,
    available: bool,
}

/// Returns the foreground window's title + exe name so Prism can be context-aware
/// ("knows what you're working on") privately. Skips our own overlay implicitly —
/// the pill is a no-activate window, so it rarely becomes foreground.
#[cfg(target_os = "windows")]
#[tauri::command(async)]
fn get_foreground_app() -> ForegroundApp {
    use windows::Win32::UI::WindowsAndMessaging::{
        GetForegroundWindow, GetWindowTextLengthW, GetWindowTextW, GetWindowThreadProcessId,
    };
    use windows::Win32::System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32,
        PROCESS_QUERY_LIMITED_INFORMATION,
    };
    use windows::Win32::Foundation::CloseHandle;
    use windows::core::PWSTR;

    unsafe {
        let hwnd = GetForegroundWindow();
        if hwnd.0.is_null() {
            return ForegroundApp::default();
        }

        // Window title (truncated below for privacy/size).
        let len = GetWindowTextLengthW(hwnd);
        let mut title = String::new();
        if len > 0 {
            let mut buf = vec![0u16; (len + 1) as usize];
            let copied = GetWindowTextW(hwnd, &mut buf);
            if copied > 0 {
                title = String::from_utf16_lossy(&buf[..copied as usize]);
            }
        }

        // Executable name (basename) from the owning process.
        let mut pid: u32 = 0;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        let mut process_name = String::new();
        if pid != 0 {
            if let Ok(handle) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) {
                if !handle.is_invalid() {
                    let mut buf = vec![0u16; 260];
                    let mut size = buf.len() as u32;
                    if QueryFullProcessImageNameW(
                        handle,
                        PROCESS_NAME_WIN32,
                        PWSTR(buf.as_mut_ptr()),
                        &mut size,
                    )
                    .is_ok()
                        && size > 0
                    {
                        let full = String::from_utf16_lossy(&buf[..size as usize]);
                        process_name = full
                            .rsplit(|c| c == '\\' || c == '/')
                            .next()
                            .unwrap_or(&full)
                            .to_string();
                    }
                    let _ = CloseHandle(handle);
                }
            }
        }

        let title: String = title.chars().take(140).collect();
        ForegroundApp {
            title,
            process_name,
            available: true,
        }
    }
}

#[cfg(not(target_os = "windows"))]
#[tauri::command]
fn get_foreground_app() -> ForegroundApp {
    ForegroundApp::default()
}

// System monitor: a single shared sysinfo::System kept alive across calls so CPU
// usage is a valid delta between refreshes (the frontend polls every ~2.5s).
static SYSTEM_MONITOR: once_cell::sync::Lazy<std::sync::Mutex<sysinfo::System>> =
    once_cell::sync::Lazy::new(|| std::sync::Mutex::new(sysinfo::System::new()));

#[derive(serde::Serialize, Default)]
struct SystemStats {
    #[serde(rename = "cpuPercent")]
    cpu_percent: f32,
    #[serde(rename = "memUsedMb")]
    mem_used_mb: u64,
    #[serde(rename = "memTotalMb")]
    mem_total_mb: u64,
    #[serde(rename = "memPercent")]
    mem_percent: f32,
}

/// Returns current CPU% (system-wide) and RAM usage. CPU is the delta since the
/// previous call, so the first reading after launch reads ~0 until the next poll.
#[tauri::command(async)]
fn get_system_stats() -> SystemStats {
    let mut sys = match SYSTEM_MONITOR.lock() {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    };
    sys.refresh_cpu_usage();
    sys.refresh_memory();

    let cpu_percent = sys.global_cpu_usage();
    let total = sys.total_memory(); // bytes
    let used = sys.used_memory(); // bytes
    let mem_percent = if total > 0 {
        (used as f64 / total as f64 * 100.0) as f32
    } else {
        0.0
    };

    SystemStats {
        cpu_percent,
        mem_used_mb: used / 1024 / 1024,
        mem_total_mb: total / 1024 / 1024,
        mem_percent,
    }
}

/// Resize window and re-center in a single atomic operation
/// Prevents visual glitches from separate resize + position calls
#[cfg(desktop)]
#[tauri::command]
/// `offset_x` (logical px) shifts the window's centre off the screen centre; the
/// robot-only mode uses it to park a small window right where Gee sits.
fn resize_and_center(window: tauri::Window, width: f64, height: f64, offset_x: Option<f64>) -> Result<(), String> {
    if width <= 0.0 || height <= 0.0 {
        return Err("Invalid dimensions".to_string());
    }
    
    // Resize first
    window
        .set_size(tauri::Size::Logical(tauri::LogicalSize { width, height }))
        .map_err(|e| format!("Failed to resize: {}", e))?;
    
    // Then center
    if let Ok(Some(monitor)) = window.primary_monitor() {
        let monitor_size = monitor.size();
        let scale_factor = monitor.scale_factor();
        let x = (monitor_size.width as f64 / scale_factor) / 2.0 - width / 2.0 + offset_x.unwrap_or(0.0);
        
        window
            .set_position(tauri::Position::Logical(tauri::LogicalPosition { x, y: 0.0 }))
            .map_err(|e| format!("Failed to center: {}", e))?;
    }
    
    Ok(())
}

#[cfg(not(desktop))]
#[tauri::command]
fn resize_and_center(_window: tauri::Window, _width: f64, _height: f64, _offset_x: Option<f64>) -> Result<(), String> {
    Err("Resize/center not supported on mobile".to_string())
}

/// Get current monitor scale factor for DPI-aware calculations
#[tauri::command]
fn get_scale_factor(window: tauri::Window) -> Result<f64, String> {
    let monitor = window
        .primary_monitor()
        .map_err(|e| format!("Failed to get monitor: {}", e))?
        .ok_or_else(|| "No primary monitor".to_string())?;
    
    Ok(monitor.scale_factor())
}

// =============================================================================
// Media Session Commands
// =============================================================================

/// Helper to get the current media session
#[cfg(target_os = "windows")]
fn get_current_session() -> Result<GlobalSystemMediaTransportControlsSession, String> {
    let manager = poll_session_manager()?;
    manager.GetCurrentSession()
        .map_err(|e| format!("No active media session: {}", e))
}

#[cfg(target_os = "windows")]
fn timespan_to_ms(duration: windows::Foundation::TimeSpan) -> u64 {
    if duration.Duration <= 0 { 0 } else { (duration.Duration / 10_000) as u64 }
}

#[cfg(target_os = "windows")]
fn repeat_mode_to_string(mode: MediaPlaybackAutoRepeatMode) -> String {
    if mode == MediaPlaybackAutoRepeatMode::Track {
        "track".to_string()
    } else if mode == MediaPlaybackAutoRepeatMode::List {
        "list".to_string()
    } else {
        "none".to_string()
    }
}

// =============================================================================
// Media Timeline, Repeat, Shuffle, Pause-Other Commands
// =============================================================================

#[cfg(target_os = "windows")]
#[tauri::command(async)]
fn get_media_timeline() -> Result<MediaTimeline, String> {
    let session = get_current_session()?;
    let timeline = session.GetTimelineProperties()
        .map_err(|e| format!("Failed to get timeline properties: {}", e))?;
    let position_ms = timeline.Position().map(timespan_to_ms)
        .map_err(|e| format!("Failed to get position: {}", e))?;
    let duration_ms = timeline.EndTime().map(timespan_to_ms)
        .map_err(|e| format!("Failed to get duration: {}", e))?;
    let playback_info = session.GetPlaybackInfo()
        .map_err(|e| format!("Failed to get playback info: {}", e))?;
    let controls = playback_info.Controls()
        .map_err(|e| format!("Failed to get controls: {}", e))?;
    let can_seek = controls.IsPlaybackPositionEnabled()
        .map_err(|e| format!("Failed to check seek support: {}", e))?;
    Ok(MediaTimeline { position_ms, duration_ms, can_seek })
}

#[cfg(not(target_os = "windows"))]
#[tauri::command]
fn get_media_timeline() -> Result<MediaTimeline, String> {
    Err("Media controls not supported on this platform".to_string())
}

#[cfg(target_os = "windows")]
#[tauri::command(async)]
fn seek_media(position_ms: u64) -> Result<(), String> {
    let session = get_current_session()?;
    let max_position_ms = i64::MAX as u64 / 10_000;
    if position_ms > max_position_ms {
        return Err("Playback position is too large".to_string());
    }
    let requested_position = (position_ms as i64) * 10_000;
    let op = session.TryChangePlaybackPositionAsync(requested_position)
        .map_err(|e| format!("Failed to seek: {}", e))?;
    let _success = poll_bool_op(op)?;
    Ok(())
}

#[cfg(not(target_os = "windows"))]
#[tauri::command(async)]
fn seek_media(_position_ms: u64) -> Result<(), String> {
    Err("Media controls not supported on this platform".to_string())
}

#[cfg(target_os = "windows")]
#[tauri::command(async)]
fn get_media_playback_info() -> Result<MediaPlaybackInfo, String> {
    let session = get_current_session()?;
    let playback_info = session.GetPlaybackInfo()
        .map_err(|e| format!("Failed to get playback info: {}", e))?;
    let repeat_mode = playback_info.AutoRepeatMode().ok()
        .and_then(|v| v.Value().ok())
        .map(repeat_mode_to_string)
        .unwrap_or_else(|| "none".to_string());
    let is_shuffle = playback_info.IsShuffleActive().ok()
        .and_then(|v| v.Value().ok())
        .unwrap_or(false);
    Ok(MediaPlaybackInfo { repeat_mode, is_shuffle })
}

#[cfg(not(target_os = "windows"))]
#[tauri::command(async)]
fn get_media_playback_info() -> Result<MediaPlaybackInfo, String> {
    Err("Media controls not supported on this platform".to_string())
}

#[cfg(target_os = "windows")]
#[tauri::command(async)]
fn media_toggle_repeat() -> Result<(), String> {
    let session = get_current_session()?;
    let playback_info = session.GetPlaybackInfo()
        .map_err(|e| format!("Failed to get playback info: {}", e))?;
    let current_mode = playback_info.AutoRepeatMode().ok()
        .and_then(|v| v.Value().ok())
        .unwrap_or(MediaPlaybackAutoRepeatMode::None);
    let next_mode = if current_mode == MediaPlaybackAutoRepeatMode::None {
        MediaPlaybackAutoRepeatMode::List
    } else if current_mode == MediaPlaybackAutoRepeatMode::List {
        MediaPlaybackAutoRepeatMode::Track
    } else {
        MediaPlaybackAutoRepeatMode::None
    };
    let op = session.TryChangeAutoRepeatModeAsync(next_mode)
        .map_err(|e| format!("Failed to change repeat mode: {}", e))?;
    let _success = poll_bool_op(op)?;
    Ok(())
}

#[cfg(not(target_os = "windows"))]
#[tauri::command(async)]
fn media_toggle_repeat() -> Result<(), String> {
    Err("Media controls not supported on this platform".to_string())
}

#[cfg(target_os = "windows")]
#[tauri::command(async)]
fn media_toggle_shuffle() -> Result<(), String> {
    let session = get_current_session()?;
    let playback_info = session.GetPlaybackInfo()
        .map_err(|e| format!("Failed to get playback info: {}", e))?;
    let current_shuffle = playback_info.IsShuffleActive().ok()
        .and_then(|v| v.Value().ok())
        .unwrap_or(false);
    let op = session.TryChangeShuffleActiveAsync(!current_shuffle)
        .map_err(|e| format!("Failed to toggle shuffle: {}", e))?;
    let _success = poll_bool_op(op)?;
    Ok(())
}

#[cfg(not(target_os = "windows"))]
#[tauri::command(async)]
fn media_toggle_shuffle() -> Result<(), String> {
    Err("Media controls not supported on this platform".to_string())
}

#[cfg(target_os = "windows")]
#[tauri::command(async)]
fn pause_other_sessions() -> Result<(), String> {
    let manager = poll_session_manager()?;
    let current_session = manager.GetCurrentSession()
        .map_err(|e| format!("No active media session: {}", e))?;
    let sessions = manager.GetSessions()
        .map_err(|e| format!("Failed to get sessions: {}", e))?;
    let count = sessions.Size()
        .map_err(|e| format!("Failed to get session count: {}", e))?;
    for index in 0..count {
        let session = sessions.GetAt(index)
            .map_err(|e| format!("Failed to get session: {}", e))?;
        if session == current_session { continue; }
        let playback_info = session.GetPlaybackInfo()
            .map_err(|e| format!("Failed to get playback info: {}", e))?;
        let playback_status = playback_info.PlaybackStatus()
            .map_err(|e| format!("Failed to get playback status: {}", e))?;
        if playback_status == GlobalSystemMediaTransportControlsSessionPlaybackStatus::Playing {
            let op = session.TryPauseAsync()
                .map_err(|e| format!("Failed to pause session: {}", e))?;
            let _success = poll_bool_op(op)?;
        }
    }
    Ok(())
}

#[cfg(not(target_os = "windows"))]
#[tauri::command(async)]
fn pause_other_sessions() -> Result<(), String> {
    Err("Media controls not supported on this platform".to_string())
}

// =============================================================================
// Album Art Accent Color Extraction
// =============================================================================

/// Read the raw (encoded JPEG/PNG/…) album-art bytes for a media session.
/// Returns Ok(None) when the session simply has no thumbnail.
#[cfg(target_os = "windows")]
fn read_thumbnail_bytes(
    session: &windows::Media::Control::GlobalSystemMediaTransportControlsSession,
) -> Result<Option<Vec<u8>>, String> {
    // Get media properties (async)
    let props_op = session.TryGetMediaPropertiesAsync()
        .map_err(|e| format!("Failed to get media properties: {}", e))?;

    // Poll until complete
    let mut attempts = 0;
    loop {
        let status = props_op.Status().map_err(|e| format!("Status check failed: {}", e))?;
        if status == AsyncStatus::Completed { break; }
        if status == AsyncStatus::Error {
            return Err("Failed to get media properties".to_string());
        }
        attempts += 1;
        if attempts > 100 { return Err("Timeout getting media properties".to_string()); }
        thread::sleep(Duration::from_millis(20));
    }

    let props = props_op.GetResults()
        .map_err(|e| format!("Failed to get properties result: {}", e))?;

    // Many players (and the moment right after a track change) expose no thumbnail.
    let thumbnail_ref = match props.Thumbnail() {
        Ok(t) => t,
        Err(_) => return Ok(None),
    };

    // Open the thumbnail stream
    let stream_op = thumbnail_ref.OpenReadAsync()
        .map_err(|e| format!("Failed to open thumbnail stream: {}", e))?;

    let mut attempts = 0;
    loop {
        let status = stream_op.Status().map_err(|e| format!("Stream status failed: {}", e))?;
        if status == AsyncStatus::Completed { break; }
        if status == AsyncStatus::Error {
            return Err("Failed to open thumbnail stream".to_string());
        }
        attempts += 1;
        if attempts > 100 { return Err("Timeout opening thumbnail".to_string()); }
        thread::sleep(Duration::from_millis(20));
    }

    let stream = stream_op.GetResults()
        .map_err(|e| format!("Failed to get stream: {}", e))?;

    let size = stream.Size().map_err(|e| format!("Failed to get stream size: {}", e))? as u32;
    if size == 0 {
        return Ok(None);
    }
    if size > MAX_ARTWORK_BYTES {
        return Err(format!("Thumbnail too large ({} bytes)", size));
    }

    // Read all bytes
    let reader = DataReader::CreateDataReader(&stream)
        .map_err(|e| format!("Failed to create data reader: {}", e))?;
    reader.SetInputStreamOptions(InputStreamOptions::ReadAhead)
        .map_err(|e| format!("Failed to set stream options: {}", e))?;

    let load_op = reader.LoadAsync(size)
        .map_err(|e| format!("Failed to load bytes: {}", e))?;

    let mut attempts = 0;
    loop {
        let status = load_op.Status().map_err(|e| format!("Load status failed: {}", e))?;
        if status == AsyncStatus::Completed { break; }
        if status == AsyncStatus::Error {
            return Err("Failed to load thumbnail bytes".to_string());
        }
        attempts += 1;
        if attempts > 100 { return Err("Timeout reading thumbnail".to_string()); }
        thread::sleep(Duration::from_millis(20));
    }

    let bytes_loaded = load_op.GetResults()
        .map_err(|e| format!("Failed to get loaded byte count: {}", e))?;

    let mut buf = vec![0u8; bytes_loaded as usize];
    reader.ReadBytes(&mut buf)
        .map_err(|e| format!("Failed to read bytes: {}", e))?;

    Ok(Some(buf))
}

/// Album art larger than this is refused (real covers are ~20–500 KB).
#[cfg(target_os = "windows")]
const MAX_ARTWORK_BYTES: u32 = 8 * 1024 * 1024;

/// Sniff the image type from its magic bytes (thumbnail streams don't reliably report it).
#[cfg(target_os = "windows")]
fn sniff_image_mime(bytes: &[u8]) -> &'static str {
    if bytes.starts_with(&[0x89, b'P', b'N', b'G']) {
        "image/png"
    } else if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        "image/jpeg"
    } else if bytes.starts_with(b"GIF8") {
        "image/gif"
    } else if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        "image/webp"
    } else if bytes.starts_with(b"BM") {
        "image/bmp"
    } else {
        // Best guess: most players hand out JPEG.
        "image/jpeg"
    }
}

/// Current track's album art as a `data:` URL (allowed by the CSP's img-src),
/// or None when the player provides no artwork.
#[cfg(target_os = "windows")]
#[tauri::command(async)]
fn get_media_artwork() -> Result<Option<String>, String> {
    use base64::Engine as _;
    let session = match get_current_session() {
        Ok(s) => s,
        Err(_) => return Ok(None), // nothing playing
    };
    let Some(bytes) = read_thumbnail_bytes(&session)? else {
        return Ok(None);
    };
    let mime = sniff_image_mime(&bytes);
    let encoded = base64::engine::general_purpose::STANDARD.encode(&bytes);
    Ok(Some(format!("data:{};base64,{}", mime, encoded)))
}

#[cfg(not(target_os = "windows"))]
#[tauri::command(async)]
fn get_media_artwork() -> Result<Option<String>, String> {
    Ok(None)
}

#[cfg(target_os = "windows")]
#[tauri::command(async)]
fn extract_accent_color() -> Result<AccentColorResult, String> {
    let session = get_current_session()?;
    let buf = read_thumbnail_bytes(&session)?
        .ok_or_else(|| "No thumbnail available".to_string())?;

    // Average color from raw bytes — sample every 4-byte BGRA group
    // Skip first 100 bytes (potential image header) and sample every 16th pixel for speed
    let mut r_sum: u64 = 0;
    let mut g_sum: u64 = 0;
    let mut b_sum: u64 = 0;
    let mut count: u64 = 0;
    let start = 100.min(buf.len());
    let step = 64; // sample every 16th pixel (16*4 bytes)

    let mut i = start;
    while i + 3 < buf.len() {
        let b = buf[i] as u64;
        let g = buf[i + 1] as u64;
        let r = buf[i + 2] as u64;
        // Skip very dark and very bright pixels
        if (r + g + b) > 60 && (r + g + b) < 700 {
            r_sum += r;
            g_sum += g;
            b_sum += b;
            count += 1;
        }
        i += step;
    }

    if count == 0 {
        return Ok(AccentColorResult { r: 128, g: 128, b: 128 });
    }

    Ok(AccentColorResult {
        r: (r_sum / count) as u8,
        g: (g_sum / count) as u8,
        b: (b_sum / count) as u8,
    })
}

#[cfg(not(target_os = "windows"))]
#[tauri::command(async)]
fn extract_accent_color() -> Result<AccentColorResult, String> {
    Err("Accent color extraction not supported on this platform".to_string())
}

/// Get current media session info (now playing)
#[cfg(target_os = "windows")]
#[tauri::command(async)]
fn get_media_session() -> Result<Option<MediaInfo>, String> {
    // Get session manager
    let manager = poll_session_manager()?;

    // Get the current session
    let session = match manager.GetCurrentSession() {
        Ok(s) => s,
        Err(_) => {
            return Ok(None); // No active media session
        },
    };
    
    // Get playback info
    let playback_info = session.GetPlaybackInfo()
        .map_err(|e| format!("Failed to get playback info: {}", e))?;
    
    let playback_status = playback_info.PlaybackStatus()
        .map_err(|e| format!("Failed to get playback status: {}", e))?;
    
    let is_playing = playback_status == GlobalSystemMediaTransportControlsSessionPlaybackStatus::Playing;
    
    // Get media properties
    let properties = poll_media_properties(&session)?;
    
    let title = properties.Title()
        .map(|s: HSTRING| s.to_string())
        .unwrap_or_default();
    
    let artist = properties.Artist()
        .map(|s: HSTRING| s.to_string())
        .unwrap_or_default();
    
    let album = properties.AlbumTitle()
        .map(|s: HSTRING| s.to_string())
        .ok()
        .filter(|s| !s.is_empty());
    
    // Get app name
    let app_name = session.SourceAppUserModelId()
        .map(|s: HSTRING| {
            let s = s.to_string();
            // Extract app name from the model ID
            s.split('\\').last()
                .map(|n| n.trim_end_matches(".exe").to_string())
                .unwrap_or(s)
        })
        .ok();
    
    Ok(Some(MediaInfo {
        title,
        artist,
        album,
        is_playing,
        app_name,
    }))
}

#[cfg(not(target_os = "windows"))]
#[tauri::command(async)]
fn get_media_session() -> Result<Option<MediaInfo>, String> {
    Ok(None)
}

/// Play/pause media
#[cfg(target_os = "windows")]
#[tauri::command(async)]
fn media_play_pause() -> Result<(), String> {
    let session = get_current_session()?;
    
    let op = session.TryTogglePlayPauseAsync()
        .map_err(|e| format!("Failed to toggle play/pause: {}", e))?;
    
    let _success = poll_bool_op(op)?;
    Ok(())
}

#[cfg(not(target_os = "windows"))]
#[tauri::command(async)]
fn media_play_pause() -> Result<(), String> {
    Err("Media controls not supported on this platform".to_string())
}

/// Skip to next track
#[cfg(target_os = "windows")]
#[tauri::command(async)]
fn media_next() -> Result<(), String> {
    let session = get_current_session()?;
    
    let op = session.TrySkipNextAsync()
        .map_err(|e| format!("Failed to skip next: {}", e))?;
    
    let _success = poll_bool_op(op)?;
    Ok(())
}

#[cfg(not(target_os = "windows"))]
#[tauri::command(async)]
fn media_next() -> Result<(), String> {
    Err("Media controls not supported on this platform".to_string())
}

/// Skip to previous track
#[cfg(target_os = "windows")]
#[tauri::command(async)]
fn media_previous() -> Result<(), String> {
    let session = get_current_session()?;
    
    let op = session.TrySkipPreviousAsync()
        .map_err(|e| format!("Failed to skip previous: {}", e))?;
    
    let _success = poll_bool_op(op)?;
    Ok(())
}

#[cfg(not(target_os = "windows"))]
#[tauri::command(async)]
fn media_previous() -> Result<(), String> {
    Err("Media controls not supported on this platform".to_string())
}

// =============================================================================
// Volume Control Commands
// =============================================================================

/// Get system volume
#[cfg(target_os = "windows")]
#[tauri::command(async)]
fn get_system_volume() -> Result<VolumeInfo, String> {
    ensure_com_initialized();
    unsafe {
        // Get device enumerator
        let enumerator: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)
            .map_err(|e| format!("Failed to create device enumerator: {}", e))?;
        
        // Get default audio endpoint
        let device = enumerator.GetDefaultAudioEndpoint(eRender, eConsole)
            .map_err(|e| format!("Failed to get audio endpoint: {}", e))?;
        
        // Get volume interface
        let volume: IAudioEndpointVolume = device.Activate(CLSCTX_ALL, None)
            .map_err(|e| format!("Failed to get volume interface: {}", e))?;
        
        // Get volume level (0.0 - 1.0)
        let level = volume.GetMasterVolumeLevelScalar()
            .map_err(|e| format!("Failed to get volume level: {}", e))?;
        
        // Get mute state
        let is_muted = volume.GetMute()
            .map_err(|e| format!("Failed to get mute state: {}", e))?
            .as_bool();
        
        Ok(VolumeInfo {
            level: (level * 100.0).round() as u32,
            is_muted,
        })
    }
}

#[cfg(not(target_os = "windows"))]
#[tauri::command]
fn get_system_volume() -> Result<VolumeInfo, String> {
    Ok(VolumeInfo { level: 0, is_muted: false })
}

/// Set system volume (0-100)
#[cfg(target_os = "windows")]
#[tauri::command(async)]
fn set_system_volume(level: u32) -> Result<(), String> {
    if level > 100 {
        return Err("Volume level must be 0-100".to_string());
    }

    ensure_com_initialized();
    unsafe {
        let enumerator: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)
            .map_err(|e| format!("Failed to create device enumerator: {}", e))?;
        
        let device = enumerator.GetDefaultAudioEndpoint(eRender, eConsole)
            .map_err(|e| format!("Failed to get audio endpoint: {}", e))?;
        
        let volume: IAudioEndpointVolume = device.Activate(CLSCTX_ALL, None)
            .map_err(|e| format!("Failed to get volume interface: {}", e))?;
        
        volume.SetMasterVolumeLevelScalar(level as f32 / 100.0, std::ptr::null())
            .map_err(|e| format!("Failed to set volume: {}", e))?;
        
        Ok(())
    }
}

#[cfg(not(target_os = "windows"))]
#[tauri::command(async)]
fn set_system_volume(_level: u32) -> Result<(), String> {
    Err("Volume control not supported on this platform".to_string())
}

/// Toggle mute
#[cfg(target_os = "windows")]
#[tauri::command(async)]
fn toggle_mute() -> Result<bool, String> {
    ensure_com_initialized();
    unsafe {
        let enumerator: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)
            .map_err(|e| format!("Failed to create device enumerator: {}", e))?;
        
        let device = enumerator.GetDefaultAudioEndpoint(eRender, eConsole)
            .map_err(|e| format!("Failed to get audio endpoint: {}", e))?;
        
        let volume: IAudioEndpointVolume = device.Activate(CLSCTX_ALL, None)
            .map_err(|e| format!("Failed to get volume interface: {}", e))?;
        
        let is_muted = volume.GetMute()
            .map_err(|e| format!("Failed to get mute state: {}", e))?
            .as_bool();
        
        volume.SetMute(!is_muted, std::ptr::null())
            .map_err(|e| format!("Failed to toggle mute: {}", e))?;
        
        Ok(!is_muted)
    }
}

#[cfg(not(target_os = "windows"))]
#[tauri::command(async)]
fn toggle_mute() -> Result<bool, String> {
    Err("Volume control not supported on this platform".to_string())
}

// =============================================================================
// Audio Device Commands
// =============================================================================

/// Helper to get device friendly name from IMMDevice using Windows Property Store
#[cfg(target_os = "windows")]
fn get_device_name(device: &IMMDevice) -> Result<String, String> {
    unsafe {
        // Open the property store for read access
        let store: IPropertyStore = device.OpenPropertyStore(STGM_READ)
            .map_err(|e| format!("Failed to open property store: {}", e))?;
        
        // Get the friendly name property
        let value = store.GetValue(&PKEY_Device_FriendlyName)
            .map_err(|e| format!("Failed to get device name property: {}", e))?;
        
        // Extract string from PROPVARIANT using Windows API (allocates; we must free)
        if let Ok(pwstr) = PropVariantToStringAlloc(&value) {
            if !pwstr.0.is_null() {
                let len = (0..).take_while(|&i| *pwstr.0.add(i) != 0).count();
                let slice = std::slice::from_raw_parts(pwstr.0, len);
                let name = String::from_utf16_lossy(slice);
                CoTaskMemFree(Some(pwstr.0 as *const _));
                if !name.is_empty() {
                    return Ok(name);
                }
            }
        }
        
        // Fallback: try to get a name from the device ID
        let id = get_device_id(device)?;
        let short_id = if id.len() > 8 { &id[id.len()-8..] } else { &id };
        Ok(format!("Audio Device {}", short_id))
    }
}

/// Helper to get device ID from IMMDevice
#[cfg(target_os = "windows")]
fn get_device_id(device: &IMMDevice) -> Result<String, String> {
    unsafe {
        let id = device.GetId()
            .map_err(|e| format!("Failed to get device ID: {}", e))?;
        
        // Convert PWSTR to String
        let len = (0..).take_while(|&i| *id.0.add(i) != 0).count();
        let slice = std::slice::from_raw_parts(id.0, len);
        let id_str = String::from_utf16_lossy(slice);
        
        // Free the string
        windows::Win32::System::Com::CoTaskMemFree(Some(id.0 as *const _));
        
        Ok(id_str)
    }
}

/// List all audio output devices
#[cfg(target_os = "windows")]
#[tauri::command(async)]
fn list_audio_devices() -> Result<Vec<AudioDevice>, String> {
    ensure_com_initialized();
    unsafe {
        let enumerator: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)
            .map_err(|e| format!("Failed to create device enumerator: {}", e))?;
        
        // Get default device ID for comparison
        let default_device = enumerator.GetDefaultAudioEndpoint(eRender, eMultimedia)
            .map_err(|e| format!("Failed to get default device: {}", e))?;
        let default_id = get_device_id(&default_device)?;
        
        // Enumerate all active render devices
        let collection: IMMDeviceCollection = enumerator.EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE)
            .map_err(|e| format!("Failed to enumerate devices: {}", e))?;
        
        let count = collection.GetCount()
            .map_err(|e| format!("Failed to get device count: {}", e))?;
        
        let mut devices = Vec::new();
        
        for i in 0..count {
            let device = collection.Item(i)
                .map_err(|e| format!("Failed to get device {}: {}", i, e))?;
            
            let id = get_device_id(&device)?;
            let name = get_device_name(&device).unwrap_or_else(|_| format!("Audio Device {}", i + 1));
            let is_default = id == default_id;
            
            devices.push(AudioDevice {
                id,
                name,
                is_default,
            });
        }
        
        Ok(devices)
    }
}

#[cfg(not(target_os = "windows"))]
#[tauri::command]
fn list_audio_devices() -> Result<Vec<AudioDevice>, String> {
    Ok(Vec::new())
}

/// Get the default audio device
#[cfg(target_os = "windows")]
#[tauri::command(async)]
fn get_default_audio_device() -> Result<AudioDevice, String> {
    ensure_com_initialized();
    unsafe {
        let enumerator: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)
            .map_err(|e| format!("Failed to create device enumerator: {}", e))?;
        
        let device = enumerator.GetDefaultAudioEndpoint(eRender, eMultimedia)
            .map_err(|e| format!("Failed to get default device: {}", e))?;
        
        let id = get_device_id(&device)?;
        let name = get_device_name(&device)?;
        
        Ok(AudioDevice {
            id,
            name,
            is_default: true,
        })
    }
}

#[cfg(not(target_os = "windows"))]
#[tauri::command]
fn get_default_audio_device() -> Result<AudioDevice, String> {
    Err("Audio devices not supported on this platform".to_string())
}

// =============================================================================
// Per-App Volume Commands
// =============================================================================

/// List all audio sessions (apps playing audio)
#[cfg(target_os = "windows")]
#[tauri::command(async)]
fn list_audio_sessions() -> Result<Vec<AudioSession>, String> {
    ensure_com_initialized();
    unsafe {
        let enumerator: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)
            .map_err(|e| format!("Failed to create device enumerator: {}", e))?;
        
        let device = enumerator.GetDefaultAudioEndpoint(eRender, eConsole)
            .map_err(|e| format!("Failed to get default audio endpoint: {}", e))?;
        
        // Get audio session manager
        let session_manager: IAudioSessionManager2 = device.Activate(CLSCTX_ALL, None)
            .map_err(|e| format!("Failed to get session manager: {}", e))?;
        
        // Get session enumerator
        let session_enum: IAudioSessionEnumerator = session_manager.GetSessionEnumerator()
            .map_err(|e| format!("Failed to get session enumerator: {}", e))?;
        
        let count = session_enum.GetCount()
            .map_err(|e| format!("Failed to get session count: {}", e))?;
        
        let mut sessions = Vec::new();
        
        for i in 0..count {
            let session: IAudioSessionControl = match session_enum.GetSession(i) {
                Ok(s) => s,
                Err(_) => continue,
            };
            
            // Get session control2 for more info
            let session2: IAudioSessionControl2 = match session.cast() {
                Ok(s) => s,
                Err(_) => continue,
            };
            
            // Get process ID
            let process_id = match session2.GetProcessId() {
                Ok(pid) => pid,
                Err(_) => continue,
            };
            
            // Skip system sounds (process ID 0)
            if process_id == 0 {
                continue;
            }
            
            // Get session state
            let state = session.GetState().unwrap_or(AudioSessionState(0));
            let is_active = state == AudioSessionState(1); // AudioSessionStateActive = 1
            
            // Get display name (or process name as fallback)
            let display_name = session.GetDisplayName()
                .map(|s| {
                    let len = (0..).take_while(|&i| *s.0.add(i) != 0).count();
                    let slice = std::slice::from_raw_parts(s.0, len);
                    let name = String::from_utf16_lossy(slice);
                    windows::Win32::System::Com::CoTaskMemFree(Some(s.0 as *const _));
                    name
                })
                .unwrap_or_default();
            
            // Get app name from session identifier if display name is empty
            let app_name = if display_name.is_empty() || display_name.starts_with("@{") {
                // Try to get from session identifier
                session2.GetSessionIdentifier()
                    .map(|s| {
                        let len = (0..).take_while(|&i| *s.0.add(i) != 0).count();
                        let slice = std::slice::from_raw_parts(s.0, len);
                        let id = String::from_utf16_lossy(slice);
                        windows::Win32::System::Com::CoTaskMemFree(Some(s.0 as *const _));
                        // Extract app name from session ID (usually contains exe path)
                        id.split('\\')
                            .last()
                            .map(|n| n.split('|').next().unwrap_or(n))
                            .map(|n| n.trim_end_matches(".exe").to_string())
                            .unwrap_or_else(|| format!("App {}", process_id))
                    })
                    .unwrap_or_else(|_| format!("App {}", process_id))
            } else {
                display_name
            };
            
            // Get volume interface
            let volume: ISimpleAudioVolume = match session.cast() {
                Ok(v) => v,
                Err(_) => continue,
            };
            
            let level = volume.GetMasterVolume().unwrap_or(1.0);
            let is_muted = volume.GetMute().map(|m| m.as_bool()).unwrap_or(false);
            
            sessions.push(AudioSession {
                session_id: format!("{}", process_id),
                app_name,
                process_id,
                volume: level,
                is_muted,
                is_active,
            });
        }
        
        // Sort by active status (active first), then by name
        sessions.sort_by(|a, b| {
            match (a.is_active, b.is_active) {
                (true, false) => std::cmp::Ordering::Less,
                (false, true) => std::cmp::Ordering::Greater,
                _ => a.app_name.to_lowercase().cmp(&b.app_name.to_lowercase()),
            }
        });
        
        Ok(sessions)
    }
}

#[cfg(not(target_os = "windows"))]
#[tauri::command]
fn list_audio_sessions() -> Result<Vec<AudioSession>, String> {
    Ok(Vec::new())
}

/// Set volume for a specific audio session
#[cfg(target_os = "windows")]
#[tauri::command(async)]
fn set_session_volume(process_id: u32, level: f32) -> Result<(), String> {
    if level < 0.0 || level > 1.0 {
        return Err("Volume level must be 0.0 to 1.0".to_string());
    }

    ensure_com_initialized();
    unsafe {
        let enumerator: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)
            .map_err(|e| format!("Failed to create device enumerator: {}", e))?;
        
        let device = enumerator.GetDefaultAudioEndpoint(eRender, eConsole)
            .map_err(|e| format!("Failed to get default audio endpoint: {}", e))?;
        
        let session_manager: IAudioSessionManager2 = device.Activate(CLSCTX_ALL, None)
            .map_err(|e| format!("Failed to get session manager: {}", e))?;
        
        let session_enum: IAudioSessionEnumerator = session_manager.GetSessionEnumerator()
            .map_err(|e| format!("Failed to get session enumerator: {}", e))?;
        
        let count = session_enum.GetCount()
            .map_err(|e| format!("Failed to get session count: {}", e))?;
        
        for i in 0..count {
            let session: IAudioSessionControl = match session_enum.GetSession(i) {
                Ok(s) => s,
                Err(_) => continue,
            };
            
            let session2: IAudioSessionControl2 = match session.cast() {
                Ok(s) => s,
                Err(_) => continue,
            };
            
            let pid = match session2.GetProcessId() {
                Ok(p) => p,
                Err(_) => continue,
            };
            
            if pid == process_id {
                let volume: ISimpleAudioVolume = session.cast()
                    .map_err(|e| format!("Failed to get volume interface: {}", e))?;
                
                volume.SetMasterVolume(level, std::ptr::null())
                    .map_err(|e| format!("Failed to set volume: {}", e))?;
                
                return Ok(());
            }
        }
        
        Err(format!("Session not found for process ID {}", process_id))
    }
}

#[cfg(not(target_os = "windows"))]
#[tauri::command]
fn set_session_volume(_process_id: u32, _level: f32) -> Result<(), String> {
    Err("Per-app volume not supported on this platform".to_string())
}

/// Mute/unmute a specific audio session
#[cfg(target_os = "windows")]
#[tauri::command(async)]
fn set_session_mute(process_id: u32, muted: bool) -> Result<(), String> {
    ensure_com_initialized();
    unsafe {
        let enumerator: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)
            .map_err(|e| format!("Failed to create device enumerator: {}", e))?;
        
        let device = enumerator.GetDefaultAudioEndpoint(eRender, eConsole)
            .map_err(|e| format!("Failed to get default audio endpoint: {}", e))?;
        
        let session_manager: IAudioSessionManager2 = device.Activate(CLSCTX_ALL, None)
            .map_err(|e| format!("Failed to get session manager: {}", e))?;
        
        let session_enum: IAudioSessionEnumerator = session_manager.GetSessionEnumerator()
            .map_err(|e| format!("Failed to get session enumerator: {}", e))?;
        
        let count = session_enum.GetCount()
            .map_err(|e| format!("Failed to get session count: {}", e))?;
        
        for i in 0..count {
            let session: IAudioSessionControl = match session_enum.GetSession(i) {
                Ok(s) => s,
                Err(_) => continue,
            };
            
            let session2: IAudioSessionControl2 = match session.cast() {
                Ok(s) => s,
                Err(_) => continue,
            };
            
            let pid = match session2.GetProcessId() {
                Ok(p) => p,
                Err(_) => continue,
            };
            
            if pid == process_id {
                let volume: ISimpleAudioVolume = session.cast()
                    .map_err(|e| format!("Failed to get volume interface: {}", e))?;
                
                volume.SetMute(muted, std::ptr::null())
                    .map_err(|e| format!("Failed to set mute: {}", e))?;
                
                return Ok(());
            }
        }
        
        Err(format!("Session not found for process ID {}", process_id))
    }
}

#[cfg(not(target_os = "windows"))]
#[tauri::command]
fn set_session_mute(_process_id: u32, _muted: bool) -> Result<(), String> {
    Err("Per-app mute not supported on this platform".to_string())
}

// =============================================================================
// Brightness Control Types
// =============================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BrightnessInfo {
    pub level: u32,       // 0-100
    pub min: u32,         // minimum brightness level
    pub max: u32,         // maximum brightness level
    pub is_supported: bool,
}

// =============================================================================
// Brightness Control Commands
// =============================================================================

/// Helper to get physical monitor handle
#[cfg(target_os = "windows")]
fn get_primary_physical_monitor() -> Result<PHYSICAL_MONITOR, String> {
    unsafe {
        // Get the primary monitor
        let hwnd = GetForegroundWindow();
        let hmonitor = MonitorFromWindow(hwnd, MONITOR_DEFAULTTOPRIMARY);
        
        // Get number of physical monitors
        let mut num_monitors: u32 = 0;
        GetNumberOfPhysicalMonitorsFromHMONITOR(hmonitor, &mut num_monitors)
            .map_err(|e| format!("Failed to get monitor count: {}", e))?;
        
        if num_monitors == 0 {
            return Err("No physical monitors found".to_string());
        }
        
        // Get physical monitor handles; destroy every handle we don't return so
        // repeated polling can't leak them.
        let mut monitors = vec![PHYSICAL_MONITOR::default(); num_monitors as usize];
        GetPhysicalMonitorsFromHMONITOR(hmonitor, &mut monitors)
            .map_err(|e| format!("Failed to get physical monitors: {}", e))?;

        let primary = monitors[0];
        for extra in monitors.iter().skip(1) {
            let _ = DestroyPhysicalMonitor(extra.hPhysicalMonitor);
        }
        Ok(primary)
    }
}

/// Get system brightness: try WMI (laptops) first via brightness crate, then DDC/CI (external monitors)
#[cfg(target_os = "windows")]
#[tauri::command(async)]
fn get_system_brightness() -> Result<BrightnessInfo, String> {
    ensure_com_initialized();
    // 1. Try brightness crate first (WMI - works on laptop internal panels)
    for device_result in brightness::blocking::brightness_devices() {
        if let Ok(device) = device_result {
            if let Ok(level) = device.get() {
                return Ok(BrightnessInfo {
                    level: level.min(100),
                    min: 0,
                    max: 100,
                    is_supported: true,
                });
            }
        }
    }

    // 2. Fallback: DDC/CI for external monitors
    unsafe {
        let monitor = match get_primary_physical_monitor() {
            Ok(m) => m,
            Err(_) => {
                return Ok(BrightnessInfo {
                    level: 100,
                    min: 0,
                    max: 100,
                    is_supported: false,
                });
            }
        };

        let mut min_brightness: u32 = 0;
        let mut current_brightness: u32 = 0;
        let mut max_brightness: u32 = 0;

        let result = GetMonitorBrightness(
            monitor.hPhysicalMonitor,
            &mut min_brightness,
            &mut current_brightness,
            &mut max_brightness,
        );

        let _ = DestroyPhysicalMonitor(monitor.hPhysicalMonitor);

        if result != 0 {
            let range = max_brightness - min_brightness;
            let normalized = if range > 0 {
                ((current_brightness - min_brightness) * 100) / range
            } else {
                100
            };

            Ok(BrightnessInfo {
                level: normalized,
                min: min_brightness,
                max: max_brightness,
                is_supported: true,
            })
        } else {
            Ok(BrightnessInfo {
                level: 100,
                min: 0,
                max: 100,
                is_supported: false,
            })
        }
    }
}

#[cfg(not(target_os = "windows"))]
#[tauri::command(async)]
fn get_system_brightness() -> Result<BrightnessInfo, String> {
    Ok(BrightnessInfo {
        level: 100,
        min: 0,
        max: 100,
        is_supported: false,
    })
}

/// Set system brightness (0-100): try WMI (laptops) first, then DDC/CI (external monitors)
#[cfg(target_os = "windows")]
#[tauri::command(async)]
fn set_system_brightness(level: u32) -> Result<(), String> {
    ensure_com_initialized();
    let level = level.min(100);

    // 1. Try brightness crate first (WMI - works on laptop internal panels)
    for device_result in brightness::blocking::brightness_devices() {
        if let Ok(device) = device_result {
            if device.set(level).is_ok() {
                return Ok(());
            }
        }
    }

    // 2. Fallback: DDC/CI for external monitors
    unsafe {
        let monitor = get_primary_physical_monitor()?;

        // Never write a brightness we couldn't validate: if the range query fails
        // or reports an empty range, bailing out here avoids slamming the panel to
        // its hardware minimum (near-black screen).
        let outcome: Result<(), String> = (|| {
            let mut min_brightness: u32 = 0;
            let mut current_brightness: u32 = 0;
            let mut max_brightness: u32 = 0;

            let range_ok = GetMonitorBrightness(
                monitor.hPhysicalMonitor,
                &mut min_brightness,
                &mut current_brightness,
                &mut max_brightness,
            ) != 0;
            if !range_ok {
                return Err("Failed to read brightness range - DDC/CI may not be supported".to_string());
            }

            if max_brightness <= min_brightness {
                return Err("Monitor reported an invalid brightness range".to_string());
            }

            let actual_level = min_brightness + (level * (max_brightness - min_brightness)) / 100;

            if SetMonitorBrightness(monitor.hPhysicalMonitor, actual_level) == 0 {
                return Err("Failed to set brightness - DDC/CI may not be supported".to_string());
            }
            Ok(())
        })();

        let _ = DestroyPhysicalMonitor(monitor.hPhysicalMonitor);

        outcome
    }
}

#[cfg(not(target_os = "windows"))]
#[tauri::command]
fn set_system_brightness(_level: u32) -> Result<(), String> {
    Err("Brightness control not supported on this platform".to_string())
}

// =============================================================================
// Notification Commands
// =============================================================================

/// Helper to poll notification listener access.
/// Updates the global cache on success.
#[cfg(target_os = "windows")]
fn poll_notification_access() -> Result<UserNotificationListenerAccessStatus, String> {
    let listener = UserNotificationListener::Current()
        .map_err(|e| format!("Failed to get notification listener: {}", e))?;

    let op = listener.RequestAccessAsync()
        .map_err(|e| format!("Failed to request notification access: {}", e))?;

    for _ in 0..POLL_MAX_ITERS {
        let status = op.Status().map_err(|e| format!("Failed to get status: {}", e))?;
        if status == AsyncStatus::Completed {
            let result = op.GetResults().map_err(|e| format!("Failed to get results: {}", e))?;
            NOTIFICATION_ACCESS_GRANTED.store(
                result == UserNotificationListenerAccessStatus::Allowed,
                Ordering::Relaxed,
            );
            return Ok(result);
        }
        if status == AsyncStatus::Error {
            return Err("Async operation failed".to_string());
        }
        thread::sleep(Duration::from_millis(POLL_SLEEP_MS));
    }
    Err("Timeout waiting for notification access".to_string())
}

#[cfg(not(target_os = "windows"))]
fn poll_notification_access() -> Result<(), String> {
    Err("Notifications not supported on this platform".to_string())
}

/// Helper to poll notifications list
#[cfg(target_os = "windows")]
fn poll_notifications_list(listener: &UserNotificationListener) -> Result<Vec<UserNotification>, String> {
    let op = listener.GetNotificationsAsync(windows::UI::Notifications::NotificationKinds::Toast)
        .map_err(|e| format!("Failed to get notifications: {}", e))?;

    for _ in 0..POLL_MAX_ITERS {
        let status = op.Status().map_err(|e| format!("Failed to get status: {}", e))?;
        if status == AsyncStatus::Completed {
            let notifs = op.GetResults()
                .map_err(|e| format!("Failed to get results: {}", e))?;

            let mut result = Vec::new();
            let count = notifs.Size().unwrap_or(0);
            for i in 0..count {
                if let Ok(n) = notifs.GetAt(i) {
                    result.push(n);
                }
            }
            return Ok(result);
        }
        if status == AsyncStatus::Error {
            return Err("Async operation failed".to_string());
        }
        thread::sleep(Duration::from_millis(POLL_SLEEP_MS));
    }
    Err("Timeout waiting for notifications".to_string())
}

#[cfg(not(target_os = "windows"))]
fn poll_notifications_list(_listener: &()) -> Result<Vec<()>, String> {
    Err("Notifications not supported on this platform".to_string())
}

/// Subscribe to Windows NotificationChanged with retry for transient startup races.
/// Some systems return HRESULT 0x80070490 (Element not found) even when polling works.
#[cfg(target_os = "windows")]
fn subscribe_notification_changed(
    listener: &UserNotificationListener,
    app_handle: &tauri::AppHandle,
) -> bool {
    const RETRIES: usize = 3;
    const RETRY_DELAY_MS: u64 = 500;
    const E_ELEMENT_NOT_FOUND: i32 = 0x80070490u32 as i32;

    for attempt in 1..=RETRIES {
        let handle_for_event = app_handle.clone();
        let handler = TypedEventHandler::new(
            move |_listener: &Option<UserNotificationListener>,
                  _args: &Option<UserNotificationChangedEventArgs>| {
                use tauri::Emitter;

                // Try to intercept new notifications: read content, dismiss from Windows, emit to frontend
                if let Some(args) = _args {
                    if let Ok(UserNotificationChangedKind::Added) = args.ChangeKind() {
                        if let Ok(notif_id) = args.UserNotificationId() {
                            if let Ok(listener) = UserNotificationListener::Current() {
                                if let Ok(notifications) = poll_notifications_list(&listener) {
                                    if let Some(notif) = notifications.iter().find(|n| n.Id().unwrap_or(0) == notif_id) {
                                        if let Some(sn) = extract_notification(notif, 0) {
                                            let _ = handle_for_event.emit("notification-added", &sn);
                                            // Dismiss from Windows to suppress native toast banner
                                            let _ = listener.RemoveNotification(notif_id);
                                            return Ok(());
                                        }
                                    }
                                }
                            }
                        }
                    }
                }

                // Fallback: emit generic change event (removed notifications, or failed to read)
                let _ = handle_for_event.emit("notification-changed", ());
                Ok(())
            },
        );

        match listener.NotificationChanged(&handler) {
            Ok(_) => {
                if attempt > 1 {
                    eprintln!(
                        "[PILLAR] Subscribed to NotificationChanged after retry {}",
                        attempt
                    );
                } else {
                    eprintln!("[PILLAR] Successfully subscribed to NotificationChanged");
                }
                return true;
            }
            Err(e) => {
                let code = e.code().0;
                let is_not_found = code == E_ELEMENT_NOT_FOUND;

                // Retry only for the common startup race case.
                if is_not_found && attempt < RETRIES {
                    thread::sleep(Duration::from_millis(RETRY_DELAY_MS));
                    continue;
                }

                if is_not_found {
                    eprintln!(
                        "[PILLAR] NotificationChanged not available on this system; using polling fallback"
                    );
                } else {
                    eprintln!("[PILLAR] Failed to subscribe to NotificationChanged: {:?}", e);
                    eprintln!("[PILLAR] Notifications will still work via polling fallback");
                }
                return false;
            }
        }
    }

    false
}

/// Request notification access and check if granted.
/// Also updates the cached access flag used by get_notifications().
#[cfg(target_os = "windows")]
#[tauri::command(async)]
fn check_notification_access() -> Result<bool, String> {
    ensure_com_initialized();
    let status = poll_notification_access()?;
    let allowed = status == UserNotificationListenerAccessStatus::Allowed;
    NOTIFICATION_ACCESS_GRANTED.store(allowed, Ordering::Relaxed);
    Ok(allowed)
}

#[cfg(not(target_os = "windows"))]
#[tauri::command]
fn check_notification_access() -> Result<bool, String> {
    Ok(false)
}

/// Extract a SystemNotification from a Windows UserNotification.
/// Returns None if the notification has no meaningful content.
#[cfg(target_os = "windows")]
fn extract_notification(notif: &UserNotification, idx: usize) -> Option<SystemNotification> {
    let id = notif.Id().unwrap_or(idx as u32);

    let app_name = notif
        .AppInfo()
        .ok()
        .and_then(|app_info| app_info.DisplayInfo().ok())
        .and_then(|display_info| display_info.DisplayName().ok())
        .map(|h| h.to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "Windows App".to_string());

    let aumid = notif
        .AppInfo()
        .ok()
        .and_then(|app_info| app_info.AppUserModelId().ok())
        .map(|h| h.to_string())
        .filter(|s| !s.is_empty());

    let notification = notif.Notification().ok()?;
    let visual = notification.Visual().ok()?;

    let mut title = String::new();
    let mut body = String::new();

    if let Ok(bindings) = visual.Bindings() {
        if let Ok(count) = bindings.Size() {
            for i in 0..count {
                if let Ok(binding) = bindings.GetAt(i) {
                    if let Ok(elements) = binding.GetTextElements() {
                        if let Ok(elem_count) = elements.Size() {
                            for j in 0..elem_count {
                                if let Ok(elem) = elements.GetAt(j) {
                                    if let Ok(text) = elem.Text() {
                                        let text_str = text.to_string();
                                        if title.is_empty() {
                                            title = text_str;
                                        } else if body.is_empty() {
                                            body = text_str;
                                        } else {
                                            body.push('\n');
                                            body.push_str(&text_str);
                                        }
                                    }
                                }
                            }
                        }
                    }
                    break; // Only process first binding
                }
            }
        }
    }

    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);

    let timestamp = notif
        .CreationTime()
        .ok()
        .map(|dt| {
            let ticks: i64 = dt.UniversalTime;
            const EPOCH_OFFSET_100NS: i64 = 11644473600 * 10_000_000;
            let unix_ms = ((ticks - EPOCH_OFFSET_100NS) / 10_000) as u64;
            unix_ms
        })
        .filter(|&t| t > 0 && t < now + 86400_000)
        .unwrap_or_else(|| now.saturating_sub(idx as u64 * 60000));

    if title.is_empty() && body.is_empty() {
        return None;
    }

    Some(SystemNotification {
        id,
        app_name,
        title,
        body,
        timestamp,
        aumid,
    })
}

/// Get recent notifications.
/// Uses cached access status to avoid re-polling access on every call.
#[cfg(target_os = "windows")]
#[tauri::command(async)]
fn get_notifications() -> Result<Vec<SystemNotification>, String> {
    ensure_com_initialized();
    if !NOTIFICATION_ACCESS_GRANTED.load(Ordering::Relaxed) {
        return Ok(Vec::new());
    }

    let listener = UserNotificationListener::Current()
        .map_err(|e| format!("Failed to get notification listener: {}", e))?;

    let notifications = poll_notifications_list(&listener)?;

    let result: Vec<SystemNotification> = notifications
        .iter()
        .take(10)
        .enumerate()
        .filter_map(|(idx, notif)| extract_notification(notif, idx))
        .collect();

    Ok(result)
}

#[cfg(not(target_os = "windows"))]
#[tauri::command]
fn get_notifications() -> Result<Vec<SystemNotification>, String> {
    Ok(Vec::new())
}

/// Activate (bring to foreground) the app that created the notification with the given ID.
/// Uses the same mechanism as Windows Action Center: the app is identified by its
/// AppUserModelId (AUMID); we launch it via the shell (explorer shell:AppsFolder\AUMID)
/// so both UWP and desktop apps (e.g. WhatsApp) are activated correctly.
#[cfg(target_os = "windows")]
#[tauri::command(async)]
fn activate_notification(id: u32) -> Result<(), String> {
    ensure_com_initialized();
    let listener = UserNotificationListener::Current()
        .map_err(|e| format!("Failed to get notification listener: {}", e))?;

    let access = poll_notification_access()?;
    if access != UserNotificationListenerAccessStatus::Allowed {
        return Err("Notification access not granted".to_string());
    }

    let notifications = poll_notifications_list(&listener)?;
    let notif = notifications
        .iter()
        .find(|n| n.Id().unwrap_or(0) == id)
        .ok_or_else(|| format!("Notification {} not found", id))?;

    let app_info = notif
        .AppInfo()
        .map_err(|e| format!("Failed to get app info: {}", e))?;

    let aumid = app_info
        .AppUserModelId()
        .map_err(|e| format!("AppUserModelId not available: {}", e))?
        .to_string();
    if aumid.is_empty() {
        return Err("AppUserModelId is empty".to_string());
    }

    // Allow the activated app to take foreground (same as when user clicks in Action Center).
    unsafe {
        let _ = AllowSetForegroundWindow(ASFW_ANY);
    }

    // Activate via shell:AppsFolder\{AUMID}. Try two methods:
    // 1) Open the shell path directly (lpFile = "shell:AppsFolder\AUMID")
    // 2) If that fails, run explorer.exe with the path as argument (for desktop apps)
    let shell_path = HSTRING::from(format!("shell:AppsFolder\\{}", aumid));
    let result = unsafe {
        ShellExecuteW(
            None,
            &HSTRING::from("open"),
            &shell_path,
            None,
            None,
            SW_SHOWNORMAL,
        )
    };
    if result.0 as isize > 32 {
        return Ok(());
    }
    // Fallback: explorer.exe shell:AppsFolder\AUMID (some apps need this)
    let explorer = HSTRING::from("explorer.exe");
    let params = HSTRING::from(format!("shell:AppsFolder\\{}", aumid));
    let result2 = unsafe {
        ShellExecuteW(
            None,
            &HSTRING::from("open"),
            &explorer,
            &params,
            None,
            SW_SHOWNORMAL,
        )
    };
    if result2.0 as isize <= 32 {
        return Err(format!(
            "Failed to activate app (ShellExecute returned {})",
            result2.0 as isize
        ));
    }
    Ok(())
}

#[cfg(not(target_os = "windows"))]
#[tauri::command]
fn activate_notification(_id: u32) -> Result<(), String> {
    Err("Notification activation not supported on this platform".to_string())
}

/// Activate an app by its AUMID directly (used when notification was already dismissed from Windows).
#[cfg(target_os = "windows")]
#[tauri::command(async)]
fn activate_app_by_aumid(aumid: String) -> Result<(), String> {
    ensure_com_initialized();
    if aumid.is_empty() {
        return Err("AUMID is empty".to_string());
    }

    unsafe {
        let _ = AllowSetForegroundWindow(ASFW_ANY);
    }

    let shell_path = HSTRING::from(format!("shell:AppsFolder\\{}", aumid));
    let result = unsafe {
        ShellExecuteW(
            None,
            &HSTRING::from("open"),
            &shell_path,
            None,
            None,
            SW_SHOWNORMAL,
        )
    };
    if result.0 as isize > 32 {
        return Ok(());
    }

    let explorer = HSTRING::from("explorer.exe");
    let params = HSTRING::from(format!("shell:AppsFolder\\{}", aumid));
    let result2 = unsafe {
        ShellExecuteW(
            None,
            &HSTRING::from("open"),
            &explorer,
            &params,
            None,
            SW_SHOWNORMAL,
        )
    };
    if result2.0 as isize <= 32 {
        return Err(format!(
            "Failed to activate app (ShellExecute returned {})",
            result2.0 as isize
        ));
    }
    Ok(())
}

#[cfg(not(target_os = "windows"))]
#[tauri::command]
fn activate_app_by_aumid(_aumid: String) -> Result<(), String> {
    Err("Not supported on this platform".to_string())
}

/// Dismiss a notification by ID
#[cfg(target_os = "windows")]
#[tauri::command(async)]
fn dismiss_notification(id: u32) -> Result<(), String> {
    ensure_com_initialized();
    let listener = UserNotificationListener::Current()
        .map_err(|e| format!("Failed to get notification listener: {}", e))?;
    
    listener.RemoveNotification(id)
        .map_err(|e| format!("Failed to dismiss notification: {}", e))
}

#[cfg(not(target_os = "windows"))]
#[tauri::command]
fn dismiss_notification(_id: u32) -> Result<(), String> {
    Err("Notifications not supported on this platform".to_string())
}
// =============================================================================
// Auto-Start Commands
// =============================================================================

/// Check if auto-start is enabled
#[tauri::command]
fn check_autostart_enabled(app: tauri::AppHandle) -> Result<bool, String> {
    #[cfg(desktop)]
    {
        use tauri_plugin_autostart::ManagerExt;
        app.autolaunch()
            .is_enabled()
            .map_err(|e| format!("Failed to check autostart status: {}", e))
    }
    #[cfg(not(desktop))]
    {
        Ok(false)
    }
}

/// Enable or disable auto-start
#[tauri::command]
fn set_autostart_enabled(app: tauri::AppHandle, enabled: bool) -> Result<(), String> {
    #[cfg(desktop)]
    {
        use tauri_plugin_autostart::ManagerExt;
        let autostart = app.autolaunch();
        if enabled {
            autostart.enable()
                .map_err(|e| format!("Failed to enable autostart: {}", e))
        } else {
            autostart.disable()
                .map_err(|e| format!("Failed to disable autostart: {}", e))
        }
    }
    #[cfg(not(desktop))]
    {
        Ok(())
    }
}

// =============================================================================
// Battery Commands
// =============================================================================

/// Get battery status using Win32 GetSystemPowerStatus (no WinRT, no apartment init needed)
#[cfg(target_os = "windows")]
#[tauri::command]
fn get_battery_info() -> Result<BatteryInfo, String> {
    use windows::Win32::System::Power::{GetSystemPowerStatus, SYSTEM_POWER_STATUS};

    unsafe {
        let mut sps = SYSTEM_POWER_STATUS::default();
        GetSystemPowerStatus(&mut sps)
            .map_err(|e| format!("Failed to get power status: {}", e))?;

        // BatteryFlag bit 128 = no system battery present
        let has_battery = (sps.BatteryFlag & 128) == 0;

        if !has_battery {
            return Ok(BatteryInfo {
                percent: 0,
                is_charging: false,
                is_battery_saver: false,
                has_battery: false,
            });
        }

        // BatteryLifePercent: 0–100, or 255 when unknown
        let percent = if sps.BatteryLifePercent == 255 {
            0
        } else {
            sps.BatteryLifePercent as u32
        };

        // BATTERY_FLAG_CHARGING (0x08) = battery is actively receiving charge.
        // Do NOT use ACLineStatus == 1 ("cord connected") — laptops with battery
        // conservation modes (e.g. ASUS capped at 80%) are plugged in but NOT charging,
        // so ACLineStatus=1 even though no current is flowing into the battery.
        let is_charging = (sps.BatteryFlag & 0x08) != 0;

        // SystemStatusFlag bit 1 = battery saver on
        let is_battery_saver = (sps.SystemStatusFlag & 1) != 0;

        Ok(BatteryInfo {
            percent,
            is_charging,
            is_battery_saver,
            has_battery: true,
        })
    }
}

#[cfg(not(target_os = "windows"))]
#[tauri::command]
fn get_battery_info() -> Result<BatteryInfo, String> {
    Ok(BatteryInfo {
        percent: 0,
        is_charging: false,
        is_battery_saver: false,
        has_battery: false,
    })
}

// =============================================================================
// Connectivity (charger cable, Wi-Fi, Bluetooth) — polled by the pill to animate
// connect / disconnect moments.
// =============================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ConnectivityStatus {
    /// Charger cable connected. None when there's no battery (desktops are always on AC).
    pub ac_online: Option<bool>,
    pub wifi_connected: bool,
    pub wifi_ssid: Option<String>,
    /// Bluetooth radio on/off. None when the machine has no Bluetooth radio.
    pub bluetooth_on: Option<bool>,
    /// Friendly names of currently connected Bluetooth devices (Classic + LE, deduped, sorted).
    pub bluetooth_devices: Vec<String>,
}

#[cfg(target_os = "windows")]
fn read_ac_online() -> Option<bool> {
    use windows::Win32::System::Power::{GetSystemPowerStatus, SYSTEM_POWER_STATUS};
    unsafe {
        let mut sps = SYSTEM_POWER_STATUS::default();
        GetSystemPowerStatus(&mut sps).ok()?;
        if (sps.BatteryFlag & 128) != 0 {
            return None; // no system battery
        }
        // ACLineStatus: 0 = offline, 1 = online, 255 = unknown
        match sps.ACLineStatus {
            0 => Some(false),
            1 => Some(true),
            _ => None,
        }
    }
}

#[cfg(target_os = "windows")]
fn read_wifi() -> (bool, Option<String>) {
    use windows::Networking::Connectivity::{NetworkConnectivityLevel, NetworkInformation};

    let Ok(profiles) = NetworkInformation::GetConnectionProfiles() else {
        return (false, None);
    };
    for profile in profiles {
        if !profile.IsWlanConnectionProfile().unwrap_or(false) {
            continue;
        }
        let level = profile
            .GetNetworkConnectivityLevel()
            .unwrap_or(NetworkConnectivityLevel::None);
        if level == NetworkConnectivityLevel::None {
            continue;
        }
        let ssid = profile
            .WlanConnectionProfileDetails()
            .and_then(|d| d.GetConnectedSsid())
            .map(|s| s.to_string())
            .ok()
            .filter(|s| !s.is_empty());
        return (true, ssid);
    }
    (false, None)
}

#[cfg(target_os = "windows")]
fn read_bluetooth() -> (Option<bool>, Vec<String>) {
    use windows::Devices::Bluetooth::{BluetoothConnectionStatus, BluetoothDevice, BluetoothLEDevice};
    use windows::Devices::Enumeration::DeviceInformation;
    use windows::Devices::Radios::{Radio, RadioKind, RadioState};

    let radio_on = Radio::GetRadiosAsync()
        .and_then(|op| op.get())
        .ok()
        .and_then(|radios| {
            radios
                .into_iter()
                .find(|r| r.Kind().map(|k| k == RadioKind::Bluetooth).unwrap_or(false))
                .map(|r| r.State().map(|s| s == RadioState::On).unwrap_or(false))
        });

    let mut names: Vec<String> = Vec::new();
    if radio_on == Some(true) {
        let selectors = [
            BluetoothDevice::GetDeviceSelectorFromConnectionStatus(BluetoothConnectionStatus::Connected),
            BluetoothLEDevice::GetDeviceSelectorFromConnectionStatus(BluetoothConnectionStatus::Connected),
        ];
        for selector in selectors.into_iter().flatten() {
            let Ok(devices) = DeviceInformation::FindAllAsyncAqsFilter(&selector).and_then(|op| op.get()) else {
                continue;
            };
            for device in devices {
                if let Ok(name) = device.Name() {
                    let name = name.to_string();
                    if !name.trim().is_empty() && !names.contains(&name) {
                        names.push(name);
                    }
                }
            }
        }
        names.sort();
    }
    (radio_on, names)
}

#[cfg(target_os = "windows")]
#[tauri::command(async)]
fn get_connectivity_status() -> ConnectivityStatus {
    ensure_com_initialized();
    let (wifi_connected, wifi_ssid) = read_wifi();
    let (bluetooth_on, bluetooth_devices) = read_bluetooth();
    ConnectivityStatus {
        ac_online: read_ac_online(),
        wifi_connected,
        wifi_ssid,
        bluetooth_on,
        bluetooth_devices,
    }
}

#[cfg(not(target_os = "windows"))]
#[tauri::command]
fn get_connectivity_status() -> ConnectivityStatus {
    ConnectivityStatus {
        ac_online: None,
        wifi_connected: false,
        wifi_ssid: None,
        bluetooth_on: None,
        bluetooth_devices: Vec::new(),
    }
}

#[tauri::command]
fn get_platform_capabilities() -> platform::PlatformCapabilities {
    platform::current_capabilities()
}

fn productivity_backup_path() -> std::path::PathBuf {
    let app_data = std::env::var("APPDATA").unwrap_or_else(|_| ".".to_string());
    std::path::Path::new(&app_data)
        .join("PILLAR")
        .join("productivity-backup.json")
}

fn parse_workflow_action_id(id: &str) -> Option<workflows::WorkflowActionId> {
    match id {
        "toggle_expand" => Some(workflows::WorkflowActionId::ToggleExpand),
        "open_timer_tab" => Some(workflows::WorkflowActionId::OpenTimerTab),
        "open_media_tab" => Some(workflows::WorkflowActionId::OpenMediaTab),
        "open_notifications_tab" => Some(workflows::WorkflowActionId::OpenNotificationsTab),
        "open_settings_tab" => Some(workflows::WorkflowActionId::OpenSettingsTab),
        "open_prism_tab" => Some(workflows::WorkflowActionId::OpenPrismTab),
        "open_productivity_tab" => Some(workflows::WorkflowActionId::OpenProductivityTab),
        "quick_add_task" => Some(workflows::WorkflowActionId::QuickAddTask),
        _ => None,
    }
}

// =============================================================================
// Pill visibility (hide while working, bring back via hotkey / tray / menu)
// =============================================================================

/// True while the user has hidden the pill. The window is hidden at the OS level
/// (not just visually), so it can't overlap or intercept clicks on other apps.
#[cfg(desktop)]
static PILL_HIDDEN: AtomicBool = AtomicBool::new(false);

/// Tray "Hide GEE / Show GEE" item, kept so its label tracks the current state.
#[cfg(desktop)]
struct TrayVisibilityItem(MenuItem<tauri::Wry>);

#[cfg(desktop)]
const HIDE_SHORTCUT_LABEL: &str = "Alt+Shift+H";

/// Show the window WITHOUT activating it, so bringing the pill back never steals
/// keyboard focus from the editor/browser the user is typing in.
#[cfg(target_os = "windows")]
fn show_window_no_activate(window: &tauri::WebviewWindow) {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::{ShowWindow, SW_SHOWNOACTIVATE};
    match window.hwnd() {
        // Tauri's HWND comes from a different `windows` crate version; both wrap
        // the same raw pointer, so re-wrap it for our version.
        Ok(hwnd) => unsafe {
            let _ = ShowWindow(HWND(hwnd.0 as _), SW_SHOWNOACTIVATE);
        },
        Err(_) => {
            let _ = window.show();
        }
    }
}

#[cfg(all(desktop, not(target_os = "windows")))]
fn show_window_no_activate(window: &tauri::WebviewWindow) {
    let _ = window.show();
}

#[cfg(desktop)]
fn set_pill_visible(app: &tauri::AppHandle, visible: bool) {
    use tauri::Emitter;
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    if visible {
        show_window_no_activate(&window);
    } else {
        let _ = window.hide();
    }
    PILL_HIDDEN.store(!visible, Ordering::Relaxed);
    if let Some(item) = app.try_state::<TrayVisibilityItem>() {
        let label = if visible {
            format!("Hide GEE ({})", HIDE_SHORTCUT_LABEL)
        } else {
            format!("Show GEE ({})", HIDE_SHORTCUT_LABEL)
        };
        let _ = item.0.set_text(label);
    }
    let _ = app.emit("pill-visibility", visible);
}

#[cfg(desktop)]
fn toggle_pill_visibility(app: &tauri::AppHandle) {
    set_pill_visible(app, PILL_HIDDEN.load(Ordering::Relaxed));
}

/// Tray / hotkey actions that open the panel must also un-hide the pill, otherwise
/// they'd expand an invisible window.
#[cfg(desktop)]
fn emit_action_and_show(
    app: &tauri::AppHandle,
    id: workflows::WorkflowActionId,
    source: &str,
    args: Option<serde_json::Value>,
) {
    if PILL_HIDDEN.load(Ordering::Relaxed) {
        set_pill_visible(app, true);
    }
    workflows::emit_action(app, id, source, args);
}

#[cfg(desktop)]
#[tauri::command]
fn set_pill_hidden(app: tauri::AppHandle, hidden: bool) {
    set_pill_visible(&app, !hidden);
}

#[cfg(not(desktop))]
#[tauri::command]
fn set_pill_hidden(_hidden: bool) {}

/// Give the pill keyboard focus. Called when the panel is opened (click, tray,
/// hotkey) so typing works and so clicking back into another app blurs the
/// window — which is what auto-collapses the panel.
#[cfg(desktop)]
#[tauri::command]
fn focus_pill_window(window: tauri::WebviewWindow) -> Result<(), String> {
    window.set_focus().map_err(|e| e.to_string())
}

#[cfg(not(desktop))]
#[tauri::command]
fn focus_pill_window() -> Result<(), String> {
    Ok(())
}

#[cfg(desktop)]
fn register_global_shortcuts(app: &tauri::AppHandle) -> Result<(), String> {
    use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

    let mods = Modifiers::ALT | Modifiers::SHIFT;
    let hide = Shortcut::new(Some(mods), Code::KeyH);
    let toggle = Shortcut::new(Some(mods), Code::Space);
    let productivity = Shortcut::new(Some(mods), Code::KeyP);
    let prism = Shortcut::new(Some(mods), Code::KeyA);

    app.plugin(
        tauri_plugin_global_shortcut::Builder::new()
            .with_handler(move |app, shortcut, event| {
                if event.state() != ShortcutState::Pressed {
                    return;
                }
                if shortcut == &hide {
                    toggle_pill_visibility(app);
                } else if shortcut == &toggle {
                    emit_action_and_show(app, workflows::WorkflowActionId::ToggleExpand, "shortcut", None);
                } else if shortcut == &productivity {
                    emit_action_and_show(app, workflows::WorkflowActionId::OpenProductivityTab, "shortcut", None);
                } else if shortcut == &prism {
                    emit_action_and_show(app, workflows::WorkflowActionId::OpenPrismTab, "shortcut", None);
                }
            })
            .build(),
    )
    .map_err(|e| e.to_string())?;

    // Register individually: one hotkey being taken by another app must not
    // prevent the others (especially hide/show) from working.
    for shortcut in [hide, toggle, productivity, prism] {
        if let Err(e) = app.global_shortcut().register(shortcut) {
            eprintln!("[PILLAR] Could not register global shortcut {:?}: {}", shortcut, e);
        }
    }
    Ok(())
}

fn validate_snapshot_internal(snapshot: &sync::ProductivitySnapshotEnvelope) -> sync::SyncValidationResult {
    let adapter = sync::StubSyncAdapter;
    sync::SyncAdapter::validate_snapshot(&adapter, snapshot)
}

#[tauri::command]
fn validate_productivity_snapshot(
    snapshot: sync::ProductivitySnapshotEnvelope,
) -> Result<sync::SyncValidationResult, String> {
    Ok(validate_snapshot_internal(&snapshot))
}

#[tauri::command]
fn export_productivity_backup(
    snapshot: sync::ProductivitySnapshotEnvelope,
) -> Result<sync::SyncValidationResult, String> {
    let validation = validate_snapshot_internal(&snapshot);
    if !validation.valid {
        return Ok(validation);
    }

    let path = productivity_backup_path();
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let json = serde_json::to_string_pretty(&snapshot).map_err(|e| e.to_string())?;
    std::fs::write(&path, json).map_err(|e| e.to_string())?;
    Ok(validation)
}

#[tauri::command]
fn import_productivity_backup(apply: bool) -> Result<sync::ImportBackupResult, String> {
    let path = productivity_backup_path();
    if !path.exists() {
        return Ok(sync::ImportBackupResult {
            validation: sync::SyncValidationResult {
                valid: false,
                conflicts: vec![sync::SyncConflictInfo {
                    reason: "validation_error".to_string(),
                    message: "No productivity backup file found.".to_string(),
                }],
            },
            snapshot: None,
        });
    }

    let content = std::fs::read_to_string(&path).map_err(|e| e.to_string())?;
    let snapshot: sync::ProductivitySnapshotEnvelope =
        serde_json::from_str(&content).map_err(|e| e.to_string())?;
    let validation = validate_snapshot_internal(&snapshot);
    if !validation.valid {
        return Ok(sync::ImportBackupResult {
            validation,
            snapshot: None,
        });
    }

    Ok(sync::ImportBackupResult {
        validation,
        snapshot: if apply { Some(snapshot) } else { None },
    })
}

#[tauri::command]
fn dispatch_workflow_action(
    app: tauri::AppHandle,
    action_id: String,
    args: Option<serde_json::Value>,
) -> Result<(), String> {
    let id = parse_workflow_action_id(&action_id)
        .ok_or_else(|| format!("Unknown workflow action: {}", action_id))?;
    workflows::emit_action(&app, id, "ui", args);
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mut builder = tauri::Builder::default();

    #[cfg(target_os = "windows")]
    {
        // The app was renamed PILLAR -> GEE. The autostart entry is keyed by app name,
        // so pin it to the original name: users who already enabled launch-at-login
        // keep working, and toggling it off still removes the existing entry.
        builder = builder.plugin(
            // (macOS launcher defaults to LaunchAgent, as before.)
            tauri_plugin_autostart::Builder::new()
                .app_name("PILLAR")
                .build(),
        );
    }

    builder
        .invoke_handler(tauri::generate_handler![
            set_click_through,
            resize_window,
            position_window,
            resize_and_center,
            is_foreground_fullscreen,
            get_foreground_app,
            get_system_stats,
            get_scale_factor,
            // Media session
            get_media_session,
            get_media_artwork,
            media_play_pause,
            media_next,
            media_previous,
            // Volume control
            get_system_volume,
            set_system_volume,
            toggle_mute,
            // Audio devices
            list_audio_devices,
            get_default_audio_device,
            // Per-app volume
            list_audio_sessions,
            set_session_volume,
            set_session_mute,
            // Brightness control
            get_system_brightness,
            set_system_brightness,
            // Notifications
            check_notification_access,
            get_notifications,
            dismiss_notification,
            activate_notification,
            activate_app_by_aumid,
            // Auto-start
            check_autostart_enabled,
            set_autostart_enabled,
            // Battery
            get_battery_info,
            // Charger / Wi-Fi / Bluetooth connect events
            get_connectivity_status,
            // Platform capabilities
            get_platform_capabilities,
            // Settings persistence
            load_settings,
            save_settings,
            // Productivity backup/sync skeleton
            validate_productivity_snapshot,
            export_productivity_backup,
            import_productivity_backup,
            // Workflow dispatch
            dispatch_workflow_action,
            // Hide / show + focus (keep the pill out of the way while working)
            set_pill_hidden,
            focus_pill_window,
            // Album art accent color
            extract_accent_color,
            // Media timeline & controls
            get_media_timeline,
            seek_media,
            get_media_playback_info,
            media_toggle_repeat,
            media_toggle_shuffle,
            pause_other_sessions,
            // Prism AI
            prism_chat,
            github_execute_action,
            open_external_url
        ])
        .setup(|app| {
            // Desktop-only UX (tray icon / window positioning). Mobile builds should skip this.
            #[cfg(desktop)]
            {
                // System tray routes through deterministic workflow IDs.
                let visibility_i = MenuItem::with_id(
                    app,
                    "toggle_visibility",
                    format!("Hide GEE ({})", HIDE_SHORTCUT_LABEL),
                    true,
                    None::<&str>,
                )
                .map_err(|e| e.to_string())?;
                app.manage(TrayVisibilityItem(visibility_i.clone()));
                let expand_i = MenuItem::with_id(app, "workflow_toggle_expand", "Toggle Expand", true, None::<&str>)
                    .map_err(|e| e.to_string())?;
                let open_prod_i = MenuItem::with_id(app, "workflow_open_productivity", "Open Productivity", true, None::<&str>)
                    .map_err(|e| e.to_string())?;
                let open_prism_i = MenuItem::with_id(app, "workflow_open_prism", "Open Prism", true, None::<&str>)
                    .map_err(|e| e.to_string())?;
                let quick_task_i = MenuItem::with_id(app, "workflow_quick_task", "Quick Add Task", true, None::<&str>)
                    .map_err(|e| e.to_string())?;
                let quit_i = MenuItem::with_id(app, "quit", "Quit GEE", true, None::<&str>)
                    .map_err(|e| e.to_string())?;
                let menu = Menu::with_items(
                    app,
                    &[&visibility_i, &expand_i, &open_prod_i, &open_prism_i, &quick_task_i, &quit_i],
                )
                .map_err(|e| e.to_string())?;
                let mut tray_builder = TrayIconBuilder::new()
                    .menu(&menu)
                    .show_menu_on_left_click(true)
                    .on_menu_event(move |app, event| {
                        match event.id.as_ref() {
                            "toggle_visibility" => {
                                toggle_pill_visibility(app);
                            }
                            "workflow_toggle_expand" => {
                                emit_action_and_show(
                                    app,
                                    workflows::WorkflowActionId::ToggleExpand,
                                    "tray",
                                    None,
                                );
                            }
                            "workflow_open_productivity" => {
                                emit_action_and_show(
                                    app,
                                    workflows::WorkflowActionId::OpenProductivityTab,
                                    "tray",
                                    None,
                                );
                            }
                            "workflow_open_prism" => {
                                emit_action_and_show(
                                    app,
                                    workflows::WorkflowActionId::OpenPrismTab,
                                    "tray",
                                    None,
                                );
                            }
                            "workflow_quick_task" => {
                                emit_action_and_show(
                                    app,
                                    workflows::WorkflowActionId::QuickAddTask,
                                    "tray",
                                    Some(serde_json::json!({ "title": "Tray quick task" })),
                                );
                            }
                            "quit" => {
                                app.exit(0);
                            }
                            _ => {}
                        }
                    });

                if let Some(icon) = app.default_window_icon() {
                    tray_builder = tray_builder.icon(icon.clone());
                }

                let _tray = tray_builder
                    .build(app)
                    .map_err(|e| e.to_string())?;

                if let Err(e) = register_global_shortcuts(&app.handle()) {
                    eprintln!("[PILLAR] Global shortcuts unavailable: {}", e);
                }

                // Window positioning is a desktop API; ignore failures.
                if let Some(window) = app.get_webview_window("main") {
                    if let Ok(Some(monitor)) = window.primary_monitor() {
                        let monitor_size = monitor.size();
                        let scale_factor = monitor.scale_factor();
                        let window_width = 450.0;
                        let x = (monitor_size.width as f64 / scale_factor) / 2.0 - window_width / 2.0;
                        let _ = window.set_position(tauri::Position::Logical(tauri::LogicalPosition {
                            x,
                            y: 0.0,
                        }));
                    }
                }
            }

            #[cfg(target_os = "windows")]
            {
                match UserNotificationListener::Current() {
                    Ok(listener) => {
                        match poll_notification_access() {
                            Ok(UserNotificationListenerAccessStatus::Allowed) => {
                                NOTIFICATION_ACCESS_GRANTED.store(true, Ordering::Relaxed);
                                let app_handle = app.handle().clone();
                                let _ = subscribe_notification_changed(&listener, &app_handle);
                            }
                            Ok(status) => {
                                eprintln!("[PILLAR] Notification access not granted: {:?}", status);
                                eprintln!("[PILLAR] Enable notification access in Windows Settings > Privacy > Notifications");
                            }
                            Err(e) => {
                                eprintln!("[PILLAR] Failed to check notification access: {}", e);
                            }
                        }
                    }
                    Err(e) => {
                        eprintln!("[PILLAR] Failed to get UserNotificationListener: {:?}", e);
                        eprintln!("[PILLAR] Notifications will still work via polling fallback");
                    }
                }
            }

            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
