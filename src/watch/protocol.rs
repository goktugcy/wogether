use serde::{Deserialize, Serialize};
use ts_rs::TS;
pub use wogether_sync::{ENGINE_VERSION, SyncCapabilities, SyncMode, SyncTiming};

pub const VERSION: u8 = 1;
pub const SUBPROTOCOL: &str = "wogether.v1";
pub const LEGACY_SUBPROTOCOL: &str = "watch-together.v1";

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum Platform {
    Netflix,
    Youtube,
    Disney,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum Avatar {
    Detective,
    Astronaut,
    Wizard,
    Pirate,
    Robot,
    Explorer,
    Quby,
    QubyPopcorn,
    QubyLove,
    QubySleepy,
    QubyParty,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct Media {
    pub platform: Platform,
    pub id: String,
}

impl Media {
    pub fn valid(&self) -> bool {
        match self.platform {
            Platform::Netflix => (6..=12).contains(&self.id.len()) && self.id.bytes().all(|c| c.is_ascii_digit()),
            Platform::Youtube => {
                self.id.len() == 11
                    && self
                        .id
                        .bytes()
                        .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
            }
            Platform::Disney => {
                self.id.len() == 36
                    && self.id.bytes().enumerate().all(|(index, c)| match index {
                        8 | 13 | 18 | 23 => c == b'-',
                        _ => matches!(c, b'0'..=b'9' | b'a'..=b'f'),
                    })
            }
        }
    }
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum Readiness {
    #[default]
    Initializing,
    Ready,
    Buffering,
    Seeking,
    Advertisement,
    Transition,
    PlaybackError,
    Disconnected,
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum Intent {
    #[default]
    Pause,
    Play,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum PlaybackPhase {
    Waiting,
    Paused,
    Blocked,
    Scheduled,
    Playing,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct Settings {
    pub strict: bool,
    pub host_only: bool,
    pub capacity: u8,
    #[serde(default = "default_lifetime")]
    pub lifetime_minutes: u16,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            strict: true,
            host_only: false,
            capacity: 8,
            lifetime_minutes: default_lifetime(),
        }
    }
}

const fn default_lifetime() -> u16 {
    720
}

/// One emoji, such as `🍿` or `👍🏽`. The original reactions keep their names (`heart`, `party`, …) on the wire
/// so extensions from 0.2.4 and earlier still show them.
#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize, TS)]
pub struct ReactionEmoji(pub String);

const NAMED_REACTIONS: [&str; 6] = ["heart", "laugh", "fire", "clap", "surprise", "party"];

impl ReactionEmoji {
    pub fn valid(&self) -> bool {
        let value = self.0.as_str();
        NAMED_REACTIONS.contains(&value) || value.len() <= 64 && single_emoji(value)
    }
}

/// Accepts a flag, a keycap, or pictographs joined by zero-width joiners, each with an optional presentation
/// selector, skin tone, and subdivision tags, so a reaction is always one emoji and never text.
fn single_emoji(value: &str) -> bool {
    let tag = |c: &char| ('\u{E0020}'..='\u{E007E}').contains(c);
    let mut chars = value.chars().peekable();
    match chars.next() {
        Some('\u{1F1E6}'..='\u{1F1FF}') => {
            matches!(chars.next(), Some('\u{1F1E6}'..='\u{1F1FF}')) && chars.next().is_none()
        }
        Some('0'..='9' | '#' | '*') => {
            chars.next_if_eq(&'\u{FE0F}');
            chars.next() == Some('\u{20E3}') && chars.next().is_none()
        }
        Some(mut base) if pictograph(base) => {
            for _ in 0..8 {
                chars.next_if_eq(&'\u{FE0F}');
                chars.next_if(|c| ('\u{1F3FB}'..='\u{1F3FF}').contains(c));
                if base == '\u{1F3F4}' && chars.next_if(tag).is_some() {
                    while chars.next_if(tag).is_some() {}
                    if chars.next() != Some('\u{E007F}') {
                        return false;
                    }
                }
                match (chars.next(), chars.next()) {
                    (None, _) => return true,
                    (Some('\u{200D}'), Some(next)) if pictograph(next) => base = next,
                    _ => return false,
                }
            }
            false
        }
        _ => false,
    }
}

fn pictograph(c: char) -> bool {
    matches!(c,
        '\u{00A9}' | '\u{00AE}' | '\u{203C}' | '\u{2049}' | '\u{2122}' | '\u{2139}' | '\u{2194}'..='\u{21AA}'
        | '\u{231A}'..='\u{23FF}' | '\u{24C2}' | '\u{25AA}'..='\u{25FE}' | '\u{2600}'..='\u{27BF}'
        | '\u{2934}'..='\u{2935}' | '\u{2B05}'..='\u{2B55}' | '\u{3030}' | '\u{303D}' | '\u{3297}' | '\u{3299}'
        | '\u{1F000}'..='\u{1F1E5}' | '\u{1F200}'..='\u{1F3FA}' | '\u{1F400}'..='\u{1FAFF}')
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
pub enum BreakEnd {
    Timed { minutes: u8 },
    Manual,
    UntilHostResumes,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
pub struct BreakPlan {
    pub id: String,
    pub planner_id: String,
    pub planner_name: String,
    pub delay_minutes: Option<u8>,
    pub end: BreakEnd,
    pub note: Option<String>,
    pub active: bool,
    #[ts(type = "number | null")]
    pub starts_at_ms: Option<u64>,
    #[ts(type = "number | null")]
    pub ends_at_ms: Option<u64>,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum BreakNoticeKind {
    Scheduled,
    Started,
    Ended,
    Cancelled,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ClientFrame {
    pub v: u8,
    pub id: String,
    pub command: Command,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
pub enum Command {
    Ping {
        #[ts(type = "number")]
        client_ms: u64,
    },
    Create {
        credential: String,
        name: String,
        media: Media,
        #[ts(type = "number")]
        position_ms: u64,
    },
    Join {
        credential: String,
        invite: String,
        name: String,
        #[serde(default)]
        #[ts(optional)]
        password: Option<String>,
    },
    Resume {
        credential: String,
        room_id: String,
    },
    Sync,
    CallAccess,
    Ready {
        media: Media,
        readiness: Readiness,
    },
    SyncProfile {
        engine: u8,
        capabilities: SyncCapabilities,
    },
    SyncMode {
        mode: SyncMode,
    },
    UpdateProfile {
        name: String,
        avatar: Option<Avatar>,
    },
    SyncHealth {
        #[ts(type = "number")]
        revision: u64,
        #[ts(type = "number")]
        observed_at_ms: u64,
        risk: bool,
        confidence: u8,
        timing: Option<SyncTiming>,
    },
    StartAck {
        #[ts(type = "number")]
        revision: u64,
        #[ts(type = "number")]
        presented_at_ms: u64,
    },
    Play {
        #[ts(type = "number")]
        revision: u64,
    },
    Pause {
        #[ts(type = "number")]
        revision: u64,
    },
    Seek {
        #[ts(type = "number")]
        revision: u64,
        #[ts(type = "number")]
        position_ms: u64,
    },
    Media {
        #[ts(type = "number")]
        revision: u64,
        media: Media,
    },
    Settings {
        settings: Settings,
    },
    SetPassword {
        password: Option<String>,
    },
    Invite,
    Revoke,
    Transfer {
        participant_id: String,
    },
    Remove {
        participant_id: String,
    },
    Leave,
    Close,
    Chat {
        body: String,
    },
    Typing {
        active: bool,
    },
    React {
        emoji: ReactionEmoji,
    },
    ScheduleBreak {
        delay_minutes: Option<u8>,
        end: BreakEnd,
        note: Option<String>,
    },
    StartBreak {
        break_id: String,
    },
    EndBreak {
        break_id: String,
    },
    CancelBreak {
        break_id: String,
    },
    Drift {
        milliseconds: i32,
    },
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
pub struct Playback {
    pub intent: Intent,
    pub phase: PlaybackPhase,
    #[ts(type = "number")]
    pub position_ms: u64,
    #[ts(type = "number")]
    pub at_ms: u64,
    #[ts(type = "number")]
    pub revision: u64,
    pub operation: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
pub struct Presence {
    pub id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub avatar: Option<Avatar>,
    pub readiness: Readiness,
    pub typing: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
pub struct RoomState {
    pub id: String,
    pub host_id: String,
    pub media: Media,
    pub playback: Playback,
    pub participants: Vec<Presence>,
    pub settings: Settings,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub profile_enabled: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub sync_engine: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub sync_mode: Option<SyncMode>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub recovery_pause: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub password_required: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub calls_enabled: Option<bool>,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub break_plan: Option<BreakPlan>,
    #[ts(type = "number")]
    pub serial: u64,
    #[ts(type = "number")]
    pub created_at_ms: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
pub struct ChatMessage {
    pub id: String,
    pub participant_id: Option<String>,
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub departed_name: Option<String>,
    pub body: String,
    #[ts(type = "number")]
    pub at_ms: u64,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum ErrorCode {
    Invalid,
    Version,
    Unauthorized,
    Forbidden,
    Expired,
    Capacity,
    Stale,
    RateLimited,
    Unavailable,
    BreakPending,
    BreakActive,
    PasswordRequired,
    IncorrectPassword,
    Banned,
    CreationDisabled,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
pub struct ServerFrame {
    pub v: u8,
    pub event: Event,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Event {
    Pong {
        #[ts(type = "number")]
        client_ms: u64,
        #[ts(type = "number")]
        server_ms: u64,
    },
    Welcome {
        participant_id: String,
        state: RoomState,
        history: Vec<ChatMessage>,
    },
    State {
        state: RoomState,
    },
    CallAccess {
        id: String,
        url: String,
        token: String,
    },
    Ack {
        id: String,
        #[ts(type = "number | null")]
        revision: Option<u64>,
    },
    Invite {
        token: String,
        #[ts(type = "number")]
        expires_at_ms: u64,
    },
    Chat {
        message: ChatMessage,
    },
    Reaction {
        emoji: ReactionEmoji,
    },
    BreakNotice {
        kind: BreakNoticeKind,
        plan: BreakPlan,
    },
    Error {
        id: Option<String>,
        code: ErrorCode,
    },
    Closed {
        reason: String,
    },
}

pub fn encode(event: Event) -> std::sync::Arc<str> {
    serde_json::to_string(&ServerFrame { v: VERSION, event })
        .expect("server frames are serializable")
        .into()
}
