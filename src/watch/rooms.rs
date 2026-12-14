use super::calls::Calls;
use super::management::{
    self, HistoryTotals, IpBan, MediaHistory, ParticipantHistory, RecentWatch, RoomRecord, ServerSettings, Usage,
};
use super::protocol::*;
use crate::config::watch::Watch;
use laravel::db::{self, AnyConnection};
use laravel::prelude::Inject;
use laravel::rate_limit::{self, Limit};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, VecDeque};
use std::net::IpAddr;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{Instant, SystemTime, UNIX_EPOCH};
use tokio::sync::{Semaphore, mpsc};
use wogether_sync::{
    HEALTH_INTERVAL_MS, HEALTH_TTL_MS, HOLD_COOLDOWN_MS, HOLD_MS, RISK_CONFIRM_MS, STALL_CONFIRM_MS, TIMING_TTL_MS,
    fresh, start_delay,
};

const DISCONNECT_GRACE: u64 = 90_000;
const DEPARTURE_NOTICE_DELAY: u64 = 2_000;

const IDLE_LIFETIME: u64 = 45 * 60 * 1000;
const INVITE_LIFETIME: u64 = 30 * 60 * 1000;
const CHAT_LIMIT: usize = 40;
const CHAT_LENGTH: usize = 400;
const MINUTE: u64 = 60_000;
const MAX_BREAK_MINUTES: u8 = 120;
const REACTION_OUTBOX_RESERVE: usize = 4;
#[derive(Clone)]
pub(super) struct Outbox {
    pub(super) sender: mpsc::Sender<Arc<str>>,
    pub(super) cancel: tokio_util::sync::CancellationToken,
}

impl Outbox {
    pub(super) fn try_send(&self, message: Arc<str>) -> Result<(), mpsc::error::TrySendError<Arc<str>>> {
        self.sender.try_send(message).inspect_err(|_| self.cancel.cancel())
    }
}
type Outcome = Result<(), ErrorCode>;

#[derive(Clone)]
pub struct Rooms {
    rooms: Arc<Mutex<BTreeMap<String, Room>>>,
    pub(super) connections: Arc<Semaphore>,
    password_workers: Arc<Semaphore>,
    pub(super) extension_origins: Arc<Vec<String>>,
    settings: Arc<Mutex<ServerSettings>>,
    bans: Arc<Mutex<BTreeMap<IpAddr, IpBan>>>,
    pending_history: Arc<Mutex<BTreeMap<String, RoomRecord>>>,
    storage: AnyConnection,
    persistence: Arc<tokio::sync::Mutex<()>>,
    calls: Option<Arc<Calls>>,
    pub(super) metrics: Arc<Metrics>,
}

#[derive(Default)]
pub(super) struct Metrics {
    pub(super) socket_errors: AtomicU64,
    pub(super) reconnects: AtomicU64,
    pub(super) buffering_events: AtomicU64,
    pub(super) drift_total_ms: AtomicU64,
    pub(super) drift_samples: AtomicU64,
}

#[derive(Clone, Debug)]
pub(super) struct Principal {
    room: String,
    participant: String,
    connection: u64,
}

struct Checkpoint {
    id: String,
    state: String,
}

#[derive(Serialize, Deserialize)]
struct Member {
    id: String,
    name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    avatar: Option<Avatar>,
    credential: [u8; 32],
    #[serde(default)]
    ip: Option<IpAddr>,
    #[serde(skip)]
    connection: Option<(u64, Outbox)>,
    #[serde(skip)]
    readiness: Readiness,
    #[serde(skip)]
    offline_since: u64,
    #[serde(skip)]
    pending_departure: bool,
    #[serde(skip)]
    typing_until: u64,
    #[serde(skip)]
    last_chat: u64,
    #[serde(skip)]
    seen: VecDeque<String>,
    #[serde(skip)]
    sync: ParticipantSync,
    #[serde(skip)]
    last_recovery_hold: Option<u64>,
    #[serde(default)]
    call_access: bool,
}

#[derive(Default)]
struct ParticipantSync {
    capabilities: Option<SyncCapabilities>,
    timing: Option<(u64, SyncTiming)>,
    last_health: Option<(u64, u64)>,
    risk: Option<(u64, u64)>,
    buffering_since: Option<u64>,
    start_ack: Option<(u64, u64, u16)>,
}

struct RecoveryHold {
    participant: String,
    until: u64,
}

struct HealthObservation {
    revision: u64,
    at: u64,
    risk: bool,
    confidence: u8,
    timing: Option<SyncTiming>,
}

#[derive(Serialize, Deserialize)]
struct Room {
    id: String,
    media: Media,
    #[serde(skip)]
    invitation: Option<String>,
    #[serde(skip)]
    invitation_hash: Option<[u8; 32]>,
    #[serde(skip)]
    invite_until: u64,
    created: u64,
    active: u64,
    settings: Settings,
    #[serde(default)]
    sync_mode: Option<SyncMode>,
    #[serde(skip)]
    recovery_hold: Option<RecoveryHold>,
    #[serde(skip)]
    recovery_cooldown_until: u64,
    playback: Playback,
    #[serde(default)]
    operation_revision: u64,
    #[serde(default)]
    password_hash: Option<String>,
    #[serde(default)]
    usage: Usage,
    #[serde(default)]
    room_break: Option<RoomBreak>,
    members: Vec<Member>,
    host: String,
    serial: u64,
    #[serde(skip)]
    history: VecDeque<ChatMessage>,
    #[serde(skip)]
    calls: Option<Arc<Calls>>,
    #[serde(default)]
    call_used: bool,
}

#[derive(Serialize, Deserialize)]
struct RoomBreak {
    plan: BreakPlan,
    resume_playback: bool,
}

impl Rooms {
    pub async fn load() -> laravel::Result<Self> {
        let config = laravel::config();
        let policy = config.section::<Watch>();
        let storage = db::default_connection()?;
        let settings = management::settings(
            &storage,
            ServerSettings {
                chat_retention_seconds: policy.chat_retention_seconds.clamp(60, 3600),
                ..ServerSettings::default()
            },
        )
        .await?;
        let bans = management::load_bans(&storage).await?;
        let rooms = Self {
            rooms: Arc::new(Mutex::new(BTreeMap::new())),
            connections: Arc::new(Semaphore::new(256)),
            password_workers: Arc::new(Semaphore::new(4)),
            extension_origins: Arc::new(
                policy
                    .extension_origins
                    .iter()
                    .map(|origin| origin.trim().to_owned())
                    .filter(|origin| !origin.is_empty())
                    .collect(),
            ),
            settings: Arc::new(Mutex::new(settings)),
            bans: Arc::new(Mutex::new(bans)),
            pending_history: Arc::new(Mutex::new(BTreeMap::new())),
            storage: storage.clone(),
            persistence: Arc::new(tokio::sync::Mutex::new(())),
            calls: Calls::configure(policy),
            metrics: Arc::new(Metrics::default()),
        };
        let now = clock_ms();
        for row in db::query!(&storage, "SELECT state FROM watch_room_checkpoints LIMIT 128")
            .select()
            .await?
        {
            let state: String = row.try_get("state")?;
            let mut room: Room = match serde_json::from_str(&state) {
                Ok(room) => room,
                Err(error) => {
                    tracing::warn!(%error, "Unreadable room checkpoint");
                    continue;
                }
            };
            room.calls.clone_from(&rooms.calls);
            let restored_at = room.usage.at_ms.max(room.active);
            for member in &mut room.members {
                member.readiness = Readiness::Disconnected;
                member.offline_since = now;
            }
            room.usage.at_ms = restored_at;
            room.record_usage(restored_at);
            if room.expired(now) {
                let expires_at = room.expires_at().max(room.usage.at_ms);
                rooms.archive(&mut room, expires_at, "Room expired.");
                continue;
            }
            {
                let bans = rooms.bans.lock().unwrap();
                for index in (0..room.members.len()).rev() {
                    if room.members[index].ip.is_some_and(|ip| bans.contains_key(&ip)) {
                        room.remove(index, "An administrator blocked your IP address.", restored_at);
                    }
                }
            }
            if room.members.is_empty() {
                rooms.archive(&mut room, restored_at, "All participants left.");
                continue;
            }
            room.usage.at_ms = now;
            room.playback.phase = PlaybackPhase::Blocked;
            room.playback.at_ms = now;
            room.playback.revision += 1;
            room.serial += 1;
            rooms.rooms.lock().unwrap().insert(room.id.clone(), room);
        }
        let open = rooms.rooms.lock().unwrap().keys().cloned().collect::<Vec<_>>();
        management::forget_closed_participants(&storage, &open).await?;
        Ok(rooms)
    }

    pub async fn flush(rooms: Inject<Self>) -> laravel::Result<()> {
        rooms.checkpoint().await
    }

    pub async fn advance_rooms(rooms: Inject<Self>) {
        let now = clock_ms();
        for room in rooms.rooms.lock().unwrap().values_mut() {
            if !room.expired(now) {
                room.advance_break(now);
                room.advance_recovery(now);
                room.announce_disconnects(now);
            }
        }
    }

    async fn checkpoint(&self) -> laravel::Result<()> {
        let _writing = self.persistence.lock().await;
        let now = clock_ms();
        let settings = self.server_settings();
        let (checkpoints, records, closed) = {
            let mut rooms = self.rooms.lock().unwrap();
            rooms.retain(|_, room| {
                if room.expired(now) {
                    self.archive(room, room.expires_at().max(room.usage.at_ms), "Room expired.");
                    room.broadcast(Event::Closed {
                        reason: "Room expired.".into(),
                    });
                    return false;
                }
                room.record_usage(now);
                room.sweep(now, settings.chat_retention_seconds * 1000);
                if room.members.is_empty() {
                    self.archive(room, now, "All participants left.");
                    return false;
                }
                true
            });
            let checkpoints = rooms
                .values()
                .map(|room| {
                    let mut state = serde_json::to_value(room).expect("finite room state");
                    state["playback"]["position_ms"] = room.position(now).into();
                    state["playback"]["at_ms"] = now.into();
                    state["playback"]["phase"] = "blocked".into();
                    Checkpoint {
                        id: room.id.clone(),
                        state: state.to_string(),
                    }
                })
                .collect::<Vec<_>>();
            let mut records: Vec<_> = rooms.values().map(|room| room.record(now, None)).collect();
            let pending = self.pending_history.lock().unwrap();
            let closed = pending.keys().cloned().collect::<Vec<_>>();
            records.extend(pending.values().cloned());
            (checkpoints, records, closed)
        };
        let cutoff = now.saturating_sub(u64::from(settings.history_retention_days) * 86_400_000);
        self.storage
            .transaction(async |tx| {
                db::query!(&mut *tx, "DELETE FROM watch_room_checkpoints")
                    .delete()
                    .await?;
                if !checkpoints.is_empty() {
                    db::query!(
                        &mut *tx,
                        "INSERT INTO watch_room_checkpoints (id, state) VALUES {...checkpoints(id, state)}"
                    )
                    .insert()
                    .await?;
                }
                management::write_history(tx, &records, cutoff).await?;
                Ok(())
            })
            .await?;
        let mut pending = self.pending_history.lock().unwrap();
        for id in closed {
            pending.remove(&id);
        }
        Ok(())
    }

    pub(super) async fn authenticate(
        &self,
        connection: u64,
        out: &Outbox,
        command: Command,
        now: u64,
        ip: IpAddr,
    ) -> Result<Principal, ErrorCode> {
        if self.bans.lock().unwrap().contains_key(&ip) {
            return Err(ErrorCode::Banned);
        }
        let verified_hash = if let Command::Join { invite, password, .. } = &command {
            let invite = hash_token(invite)?;
            let (room_id, password_hash) = {
                let rooms = self.rooms.lock().unwrap();
                let room = rooms
                    .values()
                    .find(|room| room.invitation_hash == Some(invite) && room.invite_until > now && !room.expired(now))
                    .ok_or(ErrorCode::Expired)?;
                (room.id.clone(), room.password_hash.clone())
            };
            if let Some(hash) = &password_hash {
                let password = password
                    .as_deref()
                    .filter(|password| !password.is_empty())
                    .ok_or(ErrorCode::PasswordRequired)?;
                if password.len() > 72 {
                    return Err(ErrorCode::IncorrectPassword);
                }
                let _worker = self
                    .password_workers
                    .try_acquire()
                    .map_err(|_| ErrorCode::RateLimited)?;
                rate_limit::attempt(&format!("room-password:{room_id}:{ip}"), Limit::per_minute(10))
                    .await
                    .map_err(|_| ErrorCode::Unavailable)?
                    .map_err(|_| ErrorCode::RateLimited)?;
                if !laravel::hash::check(password, hash).await {
                    return Err(ErrorCode::IncorrectPassword);
                }
            }
            password_hash
        } else {
            None
        };
        let now = now.max(clock_ms());
        let settings = self.server_settings();
        let mut rooms = self.rooms.lock().unwrap();
        if self.bans.lock().unwrap().contains_key(&ip) {
            return Err(ErrorCode::Banned);
        }
        let (room, credential, name) = match command {
            Command::Create {
                credential,
                name,
                media,
                position_ms,
            } => {
                let credential = hash_token(&credential)?;
                let name = checked_text(&name, 32)?;
                if !media.valid() || position_ms > 86_400_000 {
                    return Err(ErrorCode::Invalid);
                }
                let existing = rooms
                    .values()
                    .find(|room| room.members.iter().any(|m| m.credential == credential))
                    .map(|room| room.id.clone());
                let id = if let Some(id) = existing {
                    id
                } else {
                    if !settings.allow_room_creation {
                        return Err(ErrorCode::CreationDisabled);
                    }
                    if rooms.len() >= usize::from(settings.max_rooms) {
                        return Err(ErrorCode::Capacity);
                    }
                    let room = Room::new(media, position_ms, now)?;
                    let id = room.id.clone();
                    rooms.insert(
                        id.clone(),
                        Room {
                            settings: settings.for_room(),
                            calls: self.calls.clone(),
                            ..room
                        },
                    );
                    id
                };
                (rooms.get_mut(&id).unwrap(), credential, Some(name))
            }
            Command::Join {
                credential,
                invite,
                name,
                ..
            } => {
                let credential = hash_token(&credential)?;
                let invite = hash_token(&invite)?;
                let name = checked_text(&name, 32)?;
                let room = rooms
                    .values_mut()
                    .find(|room| room.invitation_hash == Some(invite) && room.invite_until > now)
                    .ok_or(ErrorCode::Expired)?;
                if room.password_hash != verified_hash {
                    return Err(ErrorCode::PasswordRequired);
                }
                (room, credential, Some(name))
            }
            Command::Resume { credential, room_id } => {
                let credential = hash_token(&credential)?;
                let room = rooms.get_mut(&room_id).ok_or(ErrorCode::Expired)?;
                (room, credential, None)
            }
            _ => return Err(ErrorCode::Unauthorized),
        };
        if room.expired(now) {
            return Err(ErrorCode::Expired);
        }
        room.record_usage(now);
        let member_index = if let Some(index) = room.members.iter().position(|m| m.credential == credential) {
            index
        } else {
            let name = name.ok_or(ErrorCode::Unauthorized)?;
            if room.members.len() >= usize::from(room.settings.capacity) {
                return Err(ErrorCode::Capacity);
            }
            room.members.push(Member {
                id: token()?[..24].to_owned(),
                name: unique_name(&name, &room.members, None),
                avatar: None,
                credential,
                ip: Some(ip),
                connection: None,
                readiness: Readiness::Initializing,
                offline_since: 0,
                pending_departure: false,
                typing_until: 0,
                last_chat: 0,
                seen: VecDeque::new(),
                sync: ParticipantSync::default(),
                last_recovery_hold: None,
                call_access: false,
            });
            room.members.len() - 1
        };
        let member = &mut room.members[member_index];
        member.ip = Some(ip);
        let joined = member.connection.is_none() && member.offline_since == 0;
        let replaced = member.connection.replace((connection, out.clone()));
        if let Some((_, old)) = replaced {
            let _ = old.try_send(encode(Event::Closed {
                reason: "Session opened in another connection.".into(),
            }));
        }
        if member.offline_since > 0 {
            self.metrics.reconnects.fetch_add(1, Ordering::Relaxed);
        }
        member.readiness = Readiness::Initializing;
        member.offline_since = 0;
        member.pending_departure = false;
        member.typing_until = 0;
        member.sync = ParticipantSync::default();
        let participant = member.id.clone();
        let name = member.name.clone();
        if room.host.is_empty() {
            room.host.clone_from(&participant);
        }
        room.active = now;
        room.record_usage(now);
        room.reconcile(now, None, None);
        room.serial += 1;
        room.prune_chat(now, settings.chat_retention_seconds * 1000);
        if joined {
            room.notice(format!("{name} joined the room."), now);
        }
        let _ = out.try_send(encode(Event::Welcome {
            participant_id: participant.clone(),
            state: room.snapshot(now),
            history: room.history.iter().cloned().collect(),
        }));
        room.broadcast_state(now);
        Ok(Principal {
            room: room.id.clone(),
            participant,
            connection,
        })
    }

    pub(super) async fn command(&self, principal: &Principal, frame: ClientFrame, now: u64, out: &Outbox) {
        let password_update = if let Command::SetPassword { password } = &frame.command {
            if !self.affects_stored_access(principal, &frame.command, now) {
                let _ = out.try_send(encode(Event::Error {
                    id: Some(frame.id),
                    code: ErrorCode::Forbidden,
                }));
                return;
            }
            let Ok(_worker) = self.password_workers.try_acquire() else {
                let _ = out.try_send(encode(Event::Error {
                    id: Some(frame.id),
                    code: ErrorCode::RateLimited,
                }));
                return;
            };
            match encode_room_password(password.as_deref()).await {
                Ok(hash) => Some(hash),
                Err(code) => {
                    let _ = out.try_send(encode(Event::Error {
                        id: Some(frame.id),
                        code,
                    }));
                    return;
                }
            }
        } else {
            None
        };
        let now = now.max(clock_ms());
        let retention = self.server_settings().chat_retention_seconds * 1000;
        let _writing = if self.affects_stored_access(principal, &frame.command, now) {
            let writing = self.persistence.lock().await;
            let id = &principal.room;
            if db::query!(&self.storage, "DELETE FROM watch_room_checkpoints WHERE id = {id}")
                .delete()
                .await
                .is_err()
            {
                let _ = out.try_send(encode(Event::Error {
                    id: Some(frame.id),
                    code: ErrorCode::Unavailable,
                }));
                return;
            }
            Some(writing)
        } else {
            None
        };
        let mut rooms = self.rooms.lock().unwrap();
        let Some(room) = rooms.get_mut(&principal.room).filter(|room| !room.expired(now)) else {
            let _ = out.try_send(encode(Event::Closed {
                reason: "Room expired.".into(),
            }));
            return;
        };
        let Some(index) = room.members.iter().position(|m| {
            m.id == principal.participant && m.connection.as_ref().is_some_and(|(id, _)| *id == principal.connection)
        }) else {
            let _ = out.try_send(encode(Event::Closed {
                reason: "Session is no longer active.".into(),
            }));
            return;
        };
        let signal = match frame.command {
            Command::SyncHealth {
                revision,
                observed_at_ms,
                risk,
                confidence,
                timing,
            } => Some(room.sync_health(
                index,
                HealthObservation {
                    revision,
                    at: observed_at_ms,
                    risk,
                    confidence,
                    timing,
                },
                now,
            )),
            Command::StartAck {
                revision,
                presented_at_ms,
            } => Some(room.start_ack(index, revision, presented_at_ms, now)),
            _ => None,
        };
        if let Some(result) = signal {
            if let Err(code) = result {
                let _ = out.try_send(encode(Event::Error {
                    id: Some(frame.id),
                    code,
                }));
            }
            return;
        }
        room.record_usage(now);
        room.advance_break(now);
        let duplicate = room.members[index].seen.contains(&frame.id);
        let close = !duplicate && matches!(frame.command, Command::Close) && principal.participant == room.host;
        let result = if duplicate {
            Ok(())
        } else if let Some(hash) = password_update {
            if principal.participant == room.host {
                room.password_hash = hash;
                room.changed(now);
                Ok(())
            } else {
                Err(ErrorCode::Forbidden)
            }
        } else {
            room.apply(index, &frame, now, out, retention, &self.metrics)
        };
        let event = match result {
            Ok(()) => {
                if !duplicate && let Some(member) = room.members.iter_mut().find(|m| m.id == principal.participant) {
                    if member.seen.len() == 128 {
                        member.seen.pop_front();
                    }
                    member.seen.push_back(frame.id.clone());
                }
                Event::Ack {
                    id: frame.id,
                    revision: Some(room.playback.revision),
                }
            }
            Err(code) => Event::Error {
                id: Some(frame.id),
                code,
            },
        };
        let _ = out.try_send(encode(event));
        if close {
            room.broadcast(Event::Closed {
                reason: "The host closed the room.".into(),
            });
        }
        if close || room.members.is_empty() {
            self.archive(
                room,
                now,
                if close {
                    "The host closed the room."
                } else {
                    "All participants left."
                },
            );
            rooms.remove(&principal.room);
        }
    }

    fn affects_stored_access(&self, principal: &Principal, command: &Command, now: u64) -> bool {
        if !matches!(
            command,
            Command::Leave | Command::Remove { .. } | Command::Close | Command::SetPassword { .. }
        ) {
            return false;
        }
        let rooms = self.rooms.lock().unwrap();
        let Some(room) = rooms.get(&principal.room).filter(|room| !room.expired(now)) else {
            return false;
        };
        let active = room.members.iter().any(|member| {
            member.id == principal.participant
                && member
                    .connection
                    .as_ref()
                    .is_some_and(|(id, _)| *id == principal.connection)
        });
        active && (matches!(command, Command::Leave) || principal.participant == room.host)
    }

    pub(super) fn disconnect(&self, principal: &Principal, now: u64) {
        let mut rooms = self.rooms.lock().unwrap();
        let Some(room) = rooms.get_mut(&principal.room) else {
            return;
        };
        room.record_usage(now);
        let Some(index) = room.members.iter().position(|m| {
            m.id == principal.participant && m.connection.as_ref().is_some_and(|(id, _)| *id == principal.connection)
        }) else {
            return;
        };
        room.disconnect_member(index, now);
    }

    pub(super) fn counts(&self) -> (usize, usize) {
        (
            self.rooms.lock().unwrap().len(),
            256 - self.connections.available_permits(),
        )
    }

    pub fn server_settings(&self) -> ServerSettings {
        *self.settings.lock().unwrap()
    }

    pub async fn update_server_settings(&self, settings: ServerSettings) -> laravel::Result<()> {
        if !settings.valid() {
            laravel::abort!(422);
        }
        let _writing = self.persistence.lock().await;
        management::save_settings(&self.storage, settings).await?;
        *self.settings.lock().unwrap() = settings;
        Ok(())
    }

    fn archive(&self, room: &mut Room, now: u64, reason: &str) {
        room.record_usage(now);
        if room.call_used
            && let Some(calls) = &room.calls
        {
            calls.close(&room.id, clock_ms());
        }
        let record = room.record(now, Some(reason));
        self.pending_history.lock().unwrap().insert(record.id.clone(), record);
    }

    fn history_cutoff(&self) -> u64 {
        clock_ms().saturating_sub(u64::from(self.server_settings().history_retention_days) * 86_400_000)
    }

    pub fn active_rooms(&self) -> Vec<RoomRecord> {
        let now = clock_ms();
        let mut rooms = self.rooms.lock().unwrap();
        let mut records = rooms
            .values_mut()
            .filter(|room| !room.expired(now))
            .map(|room| {
                room.record_usage(now);
                room.record(now, None)
            })
            .collect::<Vec<_>>();
        records.sort_by_key(|record| std::cmp::Reverse((record.updated_at_ms, record.created_at_ms)));
        records
    }

    pub async fn room_history(&self, page: u32, ip: Option<IpAddr>) -> laravel::Result<Vec<RoomRecord>> {
        management::history_page(&self.storage, page, self.history_cutoff(), ip).await
    }

    pub async fn recent_watches(&self, active: &[RoomRecord]) -> laravel::Result<Vec<RecentWatch>> {
        let mut recent = management::recent_watches(&self.storage, self.history_cutoff()).await?;
        recent.retain(|watch| !active.iter().any(|room| room.id == watch.room_id));
        for room in active {
            recent.extend(room.history.iter().filter(|item| item.watched_ms > 0).map(|item| {
                RecentWatch {
                    room_id: room.id.clone(),
                    entry: item.clone(),
                    activity_ms: item
                        .last_watched_at_ms
                        .unwrap_or(room.updated_at_ms.max(item.started_at_ms)),
                }
            }));
        }
        recent.sort_unstable_by_key(|watch| std::cmp::Reverse(watch.activity_ms));
        recent.truncate(12);
        Ok(recent)
    }

    pub async fn history_totals(&self, live: &[RoomRecord]) -> laravel::Result<HistoryTotals> {
        management::totals(&self.storage, live, self.history_cutoff()).await
    }

    pub async fn room_record(&self, id: &str) -> laravel::Result<Option<RoomRecord>> {
        {
            let now = clock_ms();
            let mut rooms = self.rooms.lock().unwrap();
            if let Some(room) = rooms.get_mut(id) {
                room.record_usage(now);
                return Ok(Some(room.record(now, None)));
            }
            if let Some(record) = self.pending_history.lock().unwrap().get(id) {
                return Ok(Some(record.clone()));
            }
        }
        management::room_record(&self.storage, id, self.history_cutoff()).await
    }

    pub fn ip_bans(&self) -> Vec<IpBan> {
        self.bans.lock().unwrap().values().cloned().collect()
    }

    pub async fn ban_ip(&self, ip: IpAddr, reason: String) -> laravel::Result<()> {
        let ip = ip.to_canonical();
        let now = clock_ms();
        let ban = IpBan {
            ip,
            reason,
            created_at_ms: now,
        };
        let writing = self.persistence.lock().await;
        management::put_ban(&self.storage, &ban).await?;
        {
            let mut rooms = self.rooms.lock().unwrap();
            self.bans.lock().unwrap().insert(ip, ban);
            rooms.retain(|_, room| {
                for index in (0..room.members.len()).rev() {
                    if room.members[index].ip == Some(ip) {
                        room.remove(index, "An administrator blocked your IP address.", now);
                        room.changed(now);
                    }
                }
                if room.members.is_empty() {
                    self.archive(room, now, "All participants left.");
                    return false;
                }
                true
            });
        }
        drop(writing);
        self.checkpoint().await
    }

    pub async fn unban_ip(&self, ip: IpAddr) -> laravel::Result<()> {
        let ip = ip.to_canonical();
        let _writing = self.persistence.lock().await;
        management::delete_ban(&self.storage, ip).await?;
        self.bans.lock().unwrap().remove(&ip);
        Ok(())
    }

    pub async fn admin_close_room(&self, id: &str) -> laravel::Result<()> {
        let writing = self.persistence.lock().await;
        db::query!(&self.storage, "DELETE FROM watch_room_checkpoints WHERE id = {id}")
            .delete()
            .await?;
        {
            let Some(mut room) = self.rooms.lock().unwrap().remove(id) else {
                laravel::abort!(404);
            };
            let reason = "An administrator closed the room.";
            self.archive(&mut room, clock_ms(), reason);
            room.broadcast(Event::Closed { reason: reason.into() });
        }
        drop(writing);
        self.checkpoint().await
    }

    pub async fn admin_remove_participant(&self, id: &str, participant: &str) -> laravel::Result<()> {
        let writing = self.persistence.lock().await;
        if !self
            .rooms
            .lock()
            .unwrap()
            .get(id)
            .is_some_and(|room| room.members.iter().any(|member| member.id == participant))
        {
            laravel::abort!(404);
        }
        db::query!(&self.storage, "DELETE FROM watch_room_checkpoints WHERE id = {id}")
            .delete()
            .await?;
        {
            let now = clock_ms();
            let mut rooms = self.rooms.lock().unwrap();
            let Some(room) = rooms.get_mut(id) else {
                laravel::abort!(404);
            };
            let Some(index) = room.members.iter().position(|member| member.id == participant) else {
                laravel::abort!(404);
            };
            room.remove(index, "An administrator removed you from the room.", now);
            room.changed(now);
            if room.members.is_empty() {
                self.archive(room, now, "All participants left.");
                rooms.remove(id);
            }
        }
        drop(writing);
        self.checkpoint().await
    }

    pub async fn admin_room_settings(&self, id: &str, settings: Settings) -> laravel::Result<()> {
        {
            let mut rooms = self.rooms.lock().unwrap();
            let Some(room) = rooms.get_mut(id) else {
                laravel::abort!(404);
            };
            let now = clock_ms();
            room.record_usage(now);
            if room.set_settings(settings, now).is_err() {
                laravel::abort!(422);
            }
            room.changed(now);
        }
        self.checkpoint().await
    }

    pub async fn admin_room_password(&self, id: &str, password: Option<&str>) -> laravel::Result<()> {
        let Ok(hash) = encode_room_password(password).await else {
            laravel::abort!(422);
        };
        let writing = self.persistence.lock().await;
        db::query!(&self.storage, "DELETE FROM watch_room_checkpoints WHERE id = {id}")
            .delete()
            .await?;
        {
            let mut rooms = self.rooms.lock().unwrap();
            let Some(room) = rooms.get_mut(id) else {
                laravel::abort!(404);
            };
            room.password_hash = hash;
            room.changed(clock_ms());
        }
        drop(writing);
        self.checkpoint().await
    }
}

fn timestamp(milliseconds: u64) -> String {
    let seconds = milliseconds / 1000;
    let (hours, minutes, seconds) = (seconds / 3600, seconds / 60 % 60, seconds % 60);
    if hours > 0 {
        format!("{hours}:{minutes:02}:{seconds:02}")
    } else {
        format!("{minutes}:{seconds:02}")
    }
}

impl Room {
    fn new(media: Media, position_ms: u64, now: u64) -> Result<Self, ErrorCode> {
        Ok(Self {
            id: token()?[..32].to_owned(),
            media,
            invitation: None,
            invitation_hash: None,
            invite_until: 0,
            created: now,
            active: now,
            settings: Settings::default(),
            sync_mode: None,
            recovery_hold: None,
            recovery_cooldown_until: 0,
            playback: Playback {
                intent: Intent::Pause,
                phase: PlaybackPhase::Waiting,
                position_ms,
                at_ms: now,
                revision: 0,
                operation: None,
            },
            operation_revision: 0,
            password_hash: None,
            usage: Usage {
                at_ms: now,
                ..Usage::default()
            },
            room_break: None,
            members: Vec::new(),
            host: String::new(),
            serial: 0,
            history: VecDeque::new(),
            calls: None,
            call_used: false,
        })
    }

    fn position(&self, now: u64) -> u64 {
        let elapsed = if matches!(self.playback.phase, PlaybackPhase::Scheduled | PlaybackPhase::Playing) {
            now.saturating_sub(self.playback.at_ms)
        } else {
            0
        };
        (self.playback.position_ms + elapsed).min(86_400_000)
    }

    fn record_usage(&mut self, now: u64) {
        let elapsed = now.saturating_sub(self.usage.at_ms.max(self.created));
        let watched = if matches!(self.playback.phase, PlaybackPhase::Scheduled | PlaybackPhase::Playing) {
            now.saturating_sub(self.usage.at_ms.max(self.playback.at_ms).max(self.created))
        } else {
            0
        };
        self.usage.watched_ms += watched;
        if self.usage.media.last().is_none_or(|entry| entry.media != self.media) {
            if let Some(previous) = self.usage.media.last_mut() {
                previous.ended_at_ms = Some(now);
            }
            if self.usage.media.len() == 256 {
                self.usage.media.remove(0);
            }
            self.usage.media.push(MediaHistory {
                media: self.media.clone(),
                started_at_ms: now,
                ended_at_ms: None,
                last_watched_at_ms: None,
                watched_ms: 0,
            });
        }
        if watched > 0
            && let Some(media) = self.usage.media.last_mut()
        {
            media.watched_ms += watched;
            media.last_watched_at_ms = Some(now);
        }
        for member in &self.members {
            let connected = member.connection.is_some();
            let entry = self
                .usage
                .participants
                .entry(member.id.clone())
                .or_insert_with(|| ParticipantHistory {
                    id: member.id.clone(),
                    name: member.name.clone(),
                    ip: member.ip,
                    joined_at_ms: now,
                    last_seen_at_ms: now,
                    connected_ms: 0,
                    watched_ms: 0,
                    readiness: member.readiness,
                    connected,
                });
            entry.name.clone_from(&member.name);
            entry.ip = member.ip;
            entry.readiness = member.readiness;
            entry.connected = connected;
            if connected {
                entry.last_seen_at_ms = now;
                entry.connected_ms += elapsed;
                if member.readiness == Readiness::Ready {
                    entry.watched_ms += watched;
                }
            }
        }
        if self.usage.participants.len() > 256
            && let Some(oldest) = self
                .usage
                .participants
                .values()
                .filter(|guest| !guest.connected)
                .min_by_key(|guest| guest.last_seen_at_ms)
                .map(|guest| guest.id.clone())
        {
            self.usage.participants.remove(&oldest);
        }
        self.usage.at_ms = self.usage.at_ms.max(now);
    }

    fn record(&self, now: u64, closed: Option<&str>) -> RoomRecord {
        let mut history = self.usage.media.clone();
        if let (Some(_), Some(last)) = (closed, history.last_mut()) {
            last.ended_at_ms = Some(now);
        }
        let mut participants = self.usage.participants.values().cloned().collect::<Vec<_>>();
        participants.sort_by_key(|guest| (std::cmp::Reverse(guest.connected), guest.joined_at_ms));
        if closed.is_some() {
            for guest in &mut participants {
                guest.connected = false;
                guest.forget();
            }
        }
        RoomRecord {
            id: self.id.clone(),
            media: self.media.clone(),
            host_id: self.host.clone(),
            created_at_ms: self.created,
            updated_at_ms: closed.map_or(self.active, |_| now),
            closed_at_ms: closed.map(|_| now),
            close_reason: closed.map(str::to_owned),
            password_required: self.password_hash.is_some(),
            settings: self.settings,
            watched_ms: self.usage.watched_ms,
            participants,
            history,
        }
    }

    fn set_settings(&mut self, settings: Settings, now: u64) -> Outcome {
        if !(2..=16).contains(&settings.capacity)
            || usize::from(settings.capacity) < self.members.len()
            || !(15..=720).contains(&settings.lifetime_minutes)
        {
            return Err(ErrorCode::Invalid);
        }
        if self.settings.strict != settings.strict {
            self.sync_mode = None;
            self.recovery_hold = None;
        }
        self.settings = settings;
        self.reconcile(now, None, None);
        Ok(())
    }

    fn mode(&self) -> SyncMode {
        self.sync_mode.unwrap_or(if self.settings.strict {
            SyncMode::Strict
        } else {
            SyncMode::Continuous
        })
    }

    fn start_delay(&self, now: u64) -> u64 {
        let mut timings = [(
            SyncTiming {
                rtt_ms: 0,
                jitter_ms: 0,
                uncertainty_ms: 0,
                command_ms: 0,
                hidden: false,
            },
            0,
        ); 16];
        let mut count = 0;
        let mut legacy = false;
        for member in self
            .members
            .iter()
            .filter(|member| member.readiness == Readiness::Ready)
        {
            let sync = &member.sync;
            if sync.capabilities.is_some_and(|value| value.remote_control_only) {
                continue;
            }
            let timing = sync.timing.filter(|(at, _)| now.saturating_sub(*at) <= TIMING_TTL_MS);
            if let Some((_, timing)) = timing
                && sync
                    .capabilities
                    .is_some_and(|capabilities| capabilities.scheduled_playback)
            {
                let late = sync
                    .start_ack
                    .filter(|(_, at, _)| now.saturating_sub(*at) <= TIMING_TTL_MS)
                    .map_or(0, |(_, _, late)| late);
                timings[count] = (timing, late);
                count += 1;
            } else {
                legacy = true;
            }
        }
        start_delay(&mut timings[..count], legacy)
    }

    fn sync_health(&mut self, index: usize, observation: HealthObservation, now: u64) -> Outcome {
        let HealthObservation {
            revision,
            at: observed_at,
            risk,
            confidence,
            timing,
        } = observation;
        let member = &mut self.members[index];
        let capabilities = member.sync.capabilities.ok_or(ErrorCode::Forbidden)?;
        if confidence > 100
            || risk && (!capabilities.buffer_metrics || confidence < 70)
            || timing.is_some_and(|value| !value.valid())
        {
            return Err(ErrorCode::Invalid);
        }
        if revision != self.playback.revision
            || !fresh(now, observed_at, HEALTH_TTL_MS)
            || member.sync.last_health.is_some_and(|(previous, received)| {
                observed_at <= previous || now.saturating_sub(received) < HEALTH_INTERVAL_MS
            })
        {
            return Ok(());
        }
        member.sync.last_health = Some((observed_at, now));
        if let Some(timing) = timing {
            member.sync.timing = Some((now, timing));
        }
        member.sync.risk = if risk && member.readiness == Readiness::Ready {
            let since = member
                .sync
                .risk
                .filter(|(_, last)| now.saturating_sub(*last) <= HEALTH_TTL_MS)
                .map_or(now, |(since, _)| since);
            Some((since, now))
        } else {
            None
        };
        self.advance_recovery(now);
        Ok(())
    }

    fn start_ack(&mut self, index: usize, revision: u64, presented_at: u64, now: u64) -> Outcome {
        let sync = &mut self.members[index].sync;
        if !sync.capabilities.is_some_and(|value| value.scheduled_playback) {
            return Err(ErrorCode::Forbidden);
        }
        if revision == self.playback.revision
            && self.playback.phase == PlaybackPhase::Scheduled
            && fresh(now, presented_at, HEALTH_TTL_MS)
            && presented_at.abs_diff(self.playback.at_ms) <= 2_000
            && sync.start_ack.is_none_or(|(previous, _, _)| previous != revision)
        {
            let late = presented_at.saturating_sub(self.playback.at_ms) as u16;
            sync.start_ack = Some((revision, now, late));
        }
        Ok(())
    }

    fn advance_recovery(&mut self, now: u64) {
        if self.mode() != SyncMode::Adaptive || self.playback.intent != Intent::Play {
            return;
        }
        let previous = self.playback.revision;
        if let Some(hold) = &self.recovery_hold {
            let waiting = self.members.iter().any(|member| {
                member.id == hold.participant
                    && (member.readiness != Readiness::Ready
                        || member
                            .sync
                            .risk
                            .is_some_and(|(_, last)| now.saturating_sub(last) <= HEALTH_TTL_MS))
            });
            if waiting && now < hold.until {
                return;
            }
            self.recovery_hold = None;
        } else if now < self.recovery_cooldown_until
            || !matches!(self.playback.phase, PlaybackPhase::Scheduled | PlaybackPhase::Playing)
            || now < self.playback.at_ms
        {
            return;
        } else {
            let impaired = self.members.iter_mut().find(|member| {
                let eligible = member
                    .last_recovery_hold
                    .is_none_or(|at| now.saturating_sub(at) >= 60_000)
                    && !member.sync.capabilities.is_some_and(|value| value.remote_control_only);
                eligible
                    && (member.sync.risk.is_some_and(|(since, last)| {
                        last > since
                            && last.saturating_sub(since) >= RISK_CONFIRM_MS
                            && now.saturating_sub(last) <= HEALTH_TTL_MS
                    }) || member
                        .sync
                        .buffering_since
                        .is_some_and(|since| now.saturating_sub(since) >= STALL_CONFIRM_MS)
                        || member.id == self.host
                            && member.offline_since != 0
                            && now.saturating_sub(member.offline_since) >= STALL_CONFIRM_MS)
            });
            let Some(member) = impaired else { return };
            member.last_recovery_hold = Some(now);
            self.recovery_hold = Some(RecoveryHold {
                participant: member.id.clone(),
                until: now + HOLD_MS,
            });
            self.recovery_cooldown_until = now + HOLD_COOLDOWN_MS;
        }
        self.record_usage(now);
        self.reconcile(now, None, None);
        if previous != self.playback.revision || self.recovery_hold.is_none() {
            self.changed(now);
        }
    }

    fn reconcile(&mut self, now: u64, position: Option<u64>, operation: Option<String>) {
        let required = self
            .members
            .iter()
            .filter(|m| !m.sync.capabilities.is_some_and(|value| value.remote_control_only));
        let (required, ready) = required.fold((0, 0), |(total, ready), member| {
            (total + 1, ready + usize::from(member.readiness == Readiness::Ready))
        });
        let moving = matches!(self.playback.phase, PlaybackPhase::Scheduled | PlaybackPhase::Playing);
        if self.playback.intent == Intent::Pause || position.is_some() {
            self.recovery_hold = None;
        }
        let can_play = self.mode().can_play(
            ready,
            required,
            moving && position.is_none(),
            self.recovery_hold.is_some(),
        );
        let phase = match (self.playback.intent, can_play, moving && position.is_none()) {
            (Intent::Pause, _, _)
                if self.playback.revision == 0
                    && ready == 0
                    && operation.is_none()
                    && self.room_break.as_ref().is_none_or(|value| !value.plan.active) =>
            {
                PlaybackPhase::Waiting
            }
            (Intent::Pause, _, _) => PlaybackPhase::Paused,
            (Intent::Play, false, _) => PlaybackPhase::Blocked,
            (Intent::Play, true, true) => self.playback.phase,
            (Intent::Play, true, false) => PlaybackPhase::Scheduled,
        };
        if phase != self.playback.phase || position.is_some() || operation.is_some() {
            let position = position.unwrap_or_else(|| self.position(now));
            let continuing = moving && phase == self.playback.phase && position == self.position(now);
            if !continuing {
                self.playback.position_ms = position;
                self.playback.at_ms = if phase == PlaybackPhase::Scheduled {
                    now + self.start_delay(now)
                } else {
                    now
                };
            }
            self.playback.phase = phase;
            self.playback.revision += 1;
            if operation.is_some() {
                self.operation_revision = self.playback.revision;
            }
            self.playback.operation = operation;
            if self.recovery_hold.is_none() {
                for member in &mut self.members {
                    member.sync.risk = None;
                }
            }
        }
    }

    fn apply(
        &mut self,
        index: usize,
        frame: &ClientFrame,
        now: u64,
        out: &Outbox,
        retention: u64,
        metrics: &Metrics,
    ) -> Outcome {
        let member = &self.members[index];
        let host = member.id == self.host;
        let name = member.name.clone();
        match &frame.command {
            Command::CallAccess => {
                let calls = self.calls.as_ref().ok_or(ErrorCode::Unavailable)?;
                let token = calls.access(&self.id, &member.id, &name, now);
                let _ = out.try_send(encode(Event::CallAccess {
                    id: frame.id.clone(),
                    url: calls.url.to_string(),
                    token,
                }));
                self.members[index].call_access = true;
                self.call_used = true;
                return Ok(());
            }
            Command::Sync => {
                let _ = out.try_send(encode(Event::State {
                    state: self.snapshot(now),
                }));
                return Ok(());
            }
            Command::SyncProfile { engine, capabilities } => {
                if *engine != ENGINE_VERSION {
                    return Err(ErrorCode::Version);
                }
                if !capabilities.valid() {
                    return Err(ErrorCode::Invalid);
                }
                self.members[index].sync.capabilities = Some(*capabilities);
                self.reconcile(now, None, None);
            }
            Command::SyncMode { mode } if host => {
                self.sync_mode = Some(*mode);
                self.settings.strict = *mode == SyncMode::Strict;
                self.recovery_hold = None;
                self.reconcile(now, None, None);
            }
            Command::UpdateProfile { name, avatar } => {
                let name = unique_name(&checked_text(name, 32)?, &self.members, Some(&member.id));
                if member.name == name && member.avatar == *avatar {
                    return Ok(());
                }
                self.members[index].name = name;
                self.members[index].avatar = *avatar;
            }
            Command::Drift { milliseconds } if milliseconds.unsigned_abs() <= 30_000 => {
                metrics
                    .drift_total_ms
                    .fetch_add(u64::from(milliseconds.unsigned_abs()), Ordering::Relaxed);
                metrics.drift_samples.fetch_add(1, Ordering::Relaxed);
                self.active = now;
                return Ok(());
            }
            Command::Ready { media, readiness } => {
                if *media != self.media {
                    return Err(ErrorCode::Stale);
                }
                if *readiness == Readiness::Disconnected {
                    return Err(ErrorCode::Invalid);
                }
                if member.readiness == *readiness {
                    return Ok(());
                }
                self.members[index].readiness = *readiness;
                self.members[index].sync.buffering_since = (*readiness == Readiness::Buffering).then_some(now);
                self.members[index].sync.risk = None;
                if *readiness == Readiness::Buffering {
                    metrics.buffering_events.fetch_add(1, Ordering::Relaxed);
                    self.notice(format!("{name} is buffering."), now);
                }
                self.reconcile(now, None, None);
                self.advance_recovery(now);
            }
            Command::Play { revision } | Command::Pause { revision } | Command::Seek { revision, .. } => {
                if self.settings.host_only && !host {
                    return Err(ErrorCode::Forbidden);
                }
                // Readiness changes advance the revision too. Only a newer playback command makes this one stale.
                if *revision < self.operation_revision || *revision > self.playback.revision {
                    return Err(ErrorCode::Stale);
                }
                let from = self.position(now);
                let position = match frame.command {
                    Command::Play { .. } => {
                        if let Some(break_plan) = self.room_break.as_ref().filter(|value| value.plan.active) {
                            if !host || break_plan.plan.end != BreakEnd::UntilHostResumes {
                                return Err(ErrorCode::BreakActive);
                            }
                            self.finish_break(now, BreakNoticeKind::Ended, true);
                            self.changed(now);
                            return Ok(());
                        }
                        self.playback.intent = Intent::Play;
                        None
                    }
                    Command::Pause { .. } => {
                        self.playback.intent = Intent::Pause;
                        if let Some(room_break) = self.room_break.as_mut().filter(|value| value.plan.active) {
                            room_break.resume_playback = false;
                        }
                        None
                    }
                    Command::Seek { position_ms, .. } if position_ms <= 86_400_000 => Some(position_ms),
                    _ => return Err(ErrorCode::Invalid),
                };
                if position.is_some() {
                    for participant in &mut self.members {
                        if participant.readiness == Readiness::Ready {
                            participant.readiness = Readiness::Seeking;
                        }
                        participant.sync.buffering_since = None;
                    }
                }
                self.reconcile(now, position, Some(frame.id.clone()));
                match frame.command {
                    Command::Play { .. } => self.notice(format!("{name} requested playback."), now),
                    Command::Pause { .. } => self.notice(format!("{name} paused playback."), now),
                    Command::Seek { position_ms, .. } if from.abs_diff(position_ms) >= 1000 => self.notice(
                        format!(
                            "{name} moved playback from {} to {}.",
                            timestamp(from),
                            timestamp(position_ms)
                        ),
                        now,
                    ),
                    _ => {}
                }
            }
            Command::Media { revision, media } => {
                if !host {
                    return Err(ErrorCode::Forbidden);
                }
                if *revision != self.playback.revision {
                    return Err(ErrorCode::Stale);
                }
                if !media.valid() || media.platform != self.media.platform {
                    return Err(ErrorCode::Invalid);
                }
                if *media == self.media {
                    return Ok(());
                }
                self.media.clone_from(media);
                self.record_usage(now);
                for member in &mut self.members {
                    if member.connection.is_some() {
                        member.readiness = Readiness::Transition;
                        member.sync.buffering_since = None;
                    }
                }
                self.reconcile(now, Some(0), Some(frame.id.clone()));
            }
            Command::Settings { settings } if host => {
                self.set_settings(*settings, now)?;
            }
            Command::Invite if host => {
                if self.invitation.is_none() || self.invite_until <= now {
                    let new_token = token()?;
                    self.invitation_hash = Some(hash_token(&new_token)?);
                    self.invitation = Some(new_token);
                    self.invite_until = now + INVITE_LIFETIME;
                }
                let _ = out.try_send(encode(Event::Invite {
                    token: self.invitation.clone().unwrap(),
                    expires_at_ms: self.invite_until,
                }));
            }
            Command::Revoke if host => {
                self.invitation = None;
                self.invitation_hash = None;
                self.invite_until = 0;
            }
            Command::Transfer { participant_id } if host => {
                let next = self
                    .members
                    .iter()
                    .find(|m| m.id == *participant_id && m.connection.is_some())
                    .ok_or(ErrorCode::Invalid)?;
                self.host.clone_from(&next.id);
                self.notice(format!("{} is now the host.", next.name), now);
            }
            Command::Remove { participant_id } if host && participant_id != &self.host => {
                let target = self
                    .members
                    .iter()
                    .position(|m| m.id == *participant_id)
                    .ok_or(ErrorCode::Invalid)?;
                self.remove(target, "The host removed you from the room.", now);
            }
            Command::Leave => self.remove(index, "You left the room.", now),
            Command::Close if host => return Ok(()),
            Command::Chat { body } => {
                if now.saturating_sub(member.last_chat) < 650 {
                    return Err(ErrorCode::RateLimited);
                }
                let message = ChatMessage {
                    id: token()?[..24].to_owned(),
                    participant_id: Some(member.id.clone()),
                    name: Some(name),
                    departed_name: None,
                    body: checked_text(body, CHAT_LENGTH)?,
                    at_ms: now,
                };
                self.members[index].last_chat = now;
                self.members[index].typing_until = 0;
                self.prune_chat(now, retention);
                self.add_message(message);
            }
            Command::Typing { active } => {
                if *active && member.typing_until > now + 1_800 {
                    return Ok(());
                }
                self.members[index].typing_until = if *active { now + 4_000 } else { 0 };
            }
            Command::React { emoji } => {
                if !emoji.valid() {
                    return Err(ErrorCode::Invalid);
                }
                self.active = now;
                let event = encode(Event::Reaction { emoji: emoji.clone() });
                for (_, outbox) in self.members.iter().filter_map(|member| member.connection.as_ref()) {
                    if outbox.sender.capacity() > REACTION_OUTBOX_RESERVE {
                        let _ = outbox.sender.try_send(event.clone());
                    }
                }
                return Ok(());
            }
            Command::ScheduleBreak {
                delay_minutes,
                end,
                note,
            } => {
                if self.room_break.is_some() {
                    return Err(ErrorCode::BreakPending);
                }
                if delay_minutes.is_some_and(|minutes| minutes > MAX_BREAK_MINUTES)
                    || matches!(end, BreakEnd::Timed { minutes } if !(1..=MAX_BREAK_MINUTES).contains(minutes))
                {
                    return Err(ErrorCode::Invalid);
                }
                let note = note
                    .as_deref()
                    .filter(|text| !text.trim().is_empty())
                    .map(|text| checked_text(text, 240))
                    .transpose()?;
                let plan = BreakPlan {
                    id: token()?[..24].into(),
                    planner_id: member.id.clone(),
                    planner_name: name,
                    delay_minutes: *delay_minutes,
                    end: *end,
                    note,
                    active: false,
                    starts_at_ms: delay_minutes.map(|minutes| now + u64::from(minutes) * MINUTE),
                    ends_at_ms: None,
                };
                self.room_break = Some(RoomBreak {
                    plan: plan.clone(),
                    resume_playback: false,
                });
                if *delay_minutes == Some(0) {
                    self.start_break(now);
                } else {
                    self.broadcast(Event::BreakNotice {
                        kind: BreakNoticeKind::Scheduled,
                        plan,
                    });
                }
            }
            Command::StartBreak { break_id } => {
                let plan = self.break_for(break_id)?;
                if !host && plan.planner_id != member.id {
                    return Err(ErrorCode::Forbidden);
                }
                if plan.active {
                    return Err(ErrorCode::BreakActive);
                }
                self.start_break(now);
            }
            Command::EndBreak { break_id } => {
                let plan = self.break_for(break_id)?;
                if !host && (plan.end == BreakEnd::UntilHostResumes || plan.planner_id != member.id) {
                    return Err(ErrorCode::Forbidden);
                }
                if !plan.active {
                    return Err(ErrorCode::Invalid);
                }
                self.finish_break(now, BreakNoticeKind::Ended, plan.end == BreakEnd::UntilHostResumes);
            }
            Command::CancelBreak { break_id } => {
                let plan = self.break_for(break_id)?;
                if !host && plan.planner_id != member.id {
                    return Err(ErrorCode::Forbidden);
                }
                self.finish_break(now, BreakNoticeKind::Cancelled, false);
            }
            Command::Settings { .. }
            | Command::SyncMode { .. }
            | Command::Invite
            | Command::Revoke
            | Command::Transfer { .. }
            | Command::Remove { .. }
            | Command::Close => return Err(ErrorCode::Forbidden),
            _ => return Err(ErrorCode::Invalid),
        }
        self.active = now;
        self.changed(now);
        Ok(())
    }

    fn break_for(&self, id: &str) -> Result<&BreakPlan, ErrorCode> {
        self.room_break
            .as_ref()
            .map(|value| &value.plan)
            .filter(|plan| plan.id == id)
            .ok_or(ErrorCode::Stale)
    }

    fn start_break(&mut self, now: u64) {
        let Some(value) = self.room_break.as_mut() else {
            return;
        };
        value.resume_playback = self.playback.intent == Intent::Play;
        value.plan.active = true;
        value.plan.starts_at_ms = Some(now);
        if let BreakEnd::Timed { minutes } = value.plan.end {
            value.plan.ends_at_ms = Some(now + u64::from(minutes) * MINUTE);
        }
        let plan = value.plan.clone();
        self.playback.intent = Intent::Pause;
        self.reconcile(now, None, None);
        self.active = now;
        self.broadcast(Event::BreakNotice {
            kind: BreakNoticeKind::Started,
            plan,
        });
    }

    fn finish_break(&mut self, now: u64, kind: BreakNoticeKind, play: bool) {
        let Some(value) = self.room_break.take() else {
            return;
        };
        if value.plan.active && (play || value.resume_playback) {
            self.playback.intent = Intent::Play;
            self.reconcile(now, None, None);
        }
        self.active = now;
        self.broadcast(Event::BreakNotice { kind, plan: value.plan });
    }

    fn advance_break(&mut self, now: u64) {
        let Some(plan) = self.room_break.as_ref().map(|value| &value.plan) else {
            return;
        };
        if plan.active && plan.ends_at_ms.is_some_and(|at| at <= now) {
            self.record_usage(now);
            self.finish_break(now, BreakNoticeKind::Ended, false);
        } else if !plan.active && plan.starts_at_ms.is_some_and(|at| at <= now) {
            self.record_usage(now);
            self.start_break(now);
        } else {
            return;
        }
        self.changed(now);
    }

    fn expires_at(&self) -> u64 {
        // Nobody sends commands during a long break, so its planned end counts as activity.
        let planned_until = self
            .room_break
            .as_ref()
            .and_then(|value| value.plan.ends_at_ms.or(value.plan.starts_at_ms))
            .unwrap_or_default();
        let idle_since = self.active.max(planned_until);
        (self.created + u64::from(self.settings.lifetime_minutes) * MINUTE).min(idle_since + IDLE_LIFETIME)
    }

    fn expired(&self, now: u64) -> bool {
        now >= self.expires_at()
    }

    fn disconnect_member(&mut self, index: usize, now: u64) {
        let member = &mut self.members[index];
        member.connection = None;
        member.readiness = Readiness::Disconnected;
        member.offline_since = now;
        member.pending_departure = true;
        member.typing_until = 0;
        member.sync = ParticipantSync::default();
        self.reconcile(now, None, None);
        self.changed(now);
    }

    fn announce_disconnects(&mut self, now: u64) {
        for index in 0..self.members.len() {
            let member = &mut self.members[index];
            if member.pending_departure && now.saturating_sub(member.offline_since) >= DEPARTURE_NOTICE_DELAY {
                member.pending_departure = false;
                let name = member.name.clone();
                self.announce_departure(name, now);
            }
        }
    }

    fn sweep(&mut self, now: u64, retention: u64) {
        self.prune_chat(now, retention);
        if now >= self.invite_until {
            self.invitation = None;
            self.invitation_hash = None;
        }
        let previous_count = self.members.len();
        for index in (0..previous_count).rev() {
            let member = &mut self.members[index];
            if let Some((_, sender)) = &member.connection
                && sender.sender.is_closed()
            {
                self.disconnect_member(index, now);
            } else if member.offline_since != 0 && now.saturating_sub(member.offline_since) >= DISCONNECT_GRACE {
                self.remove(index, "Connection grace period expired.", now);
                self.changed(now);
            } else if member.typing_until != 0 && now >= member.typing_until {
                member.typing_until = 0;
                self.changed(now);
            }
        }
    }

    fn remove(&mut self, index: usize, reason: &str, now: u64) {
        self.record_usage(now);
        let member = self.members.remove(index);
        if member.call_access
            && let Some(calls) = &self.calls
        {
            calls.remove(&self.id, &member.id, clock_ms());
        }
        if let Some(guest) = self.usage.participants.get_mut(&member.id) {
            guest.connected = false;
        }
        if let Some((_, sender)) = member.connection {
            let _ = sender.try_send(encode(Event::Closed { reason: reason.into() }));
        }
        if member.offline_since == 0 || member.pending_departure {
            self.announce_departure(member.name, now);
        }
        if self.host == member.id
            && let Some(next) = self
                .members
                .iter()
                .find(|m| m.connection.is_some())
                .or(self.members.first())
        {
            self.host.clone_from(&next.id);
            self.notice(format!("{} is now the host.", next.name), now);
        }
        self.reconcile(now, None, None);
    }

    fn snapshot(&self, now: u64) -> RoomState {
        let mut playback = self.playback.clone();
        if playback.phase == PlaybackPhase::Scheduled && now >= playback.at_ms {
            playback.phase = PlaybackPhase::Playing;
        }
        RoomState {
            id: self.id.clone(),
            host_id: self.host.clone(),
            media: self.media.clone(),
            playback,
            participants: self
                .members
                .iter()
                .map(|m| Presence {
                    id: m.id.clone(),
                    name: m.name.clone(),
                    avatar: m.avatar,
                    readiness: m.readiness,
                    typing: now < m.typing_until,
                })
                .collect(),
            settings: self.settings,
            profile_enabled: Some(true),
            sync_engine: Some(ENGINE_VERSION),
            sync_mode: Some(self.mode()),
            recovery_pause: self.recovery_hold.as_ref().map(|_| true),
            password_required: Some(self.password_hash.is_some()),
            calls_enabled: self.calls.as_ref().map(|_| true),
            break_plan: self.room_break.as_ref().map(|value| value.plan.clone()),
            serial: self.serial,
            created_at_ms: self.created,
        }
    }

    fn changed(&mut self, now: u64) {
        self.serial += 1;
        self.broadcast_state(now);
    }

    fn broadcast_state(&mut self, now: u64) {
        self.broadcast(Event::State {
            state: self.snapshot(now),
        });
    }

    fn broadcast(&mut self, message: Event) {
        let message = encode(message);
        for member in &mut self.members {
            if let Some((_, sender)) = &member.connection
                && sender.try_send(message.clone()).is_err()
            {
                sender.cancel.cancel();
            }
        }
    }

    fn notice(&mut self, body: String, now: u64) {
        self.system_message(body, None, now);
    }

    fn announce_departure(&mut self, name: String, now: u64) {
        self.system_message(format!("{name} left the room."), Some(name), now);
    }

    fn system_message(&mut self, body: String, departed_name: Option<String>, now: u64) {
        if let Ok(id) = token() {
            self.add_message(ChatMessage {
                id: id[..24].into(),
                participant_id: None,
                name: None,
                departed_name,
                body,
                at_ms: now,
            });
        }
    }

    fn add_message(&mut self, message: ChatMessage) {
        if self.history.len() == CHAT_LIMIT {
            self.history.pop_front();
        }
        self.history.push_back(message.clone());
        self.broadcast(Event::Chat { message });
    }

    fn prune_chat(&mut self, now: u64, retention: u64) {
        self.history
            .retain(|message| now.saturating_sub(message.at_ms) < retention);
    }
}

async fn encode_room_password(password: Option<&str>) -> Result<Option<String>, ErrorCode> {
    let Some(password) = password else {
        return Ok(None);
    };
    if !(4..=72).contains(&password.len()) || password.chars().any(char::is_control) {
        return Err(ErrorCode::Invalid);
    }
    laravel::hash::make(password)
        .await
        .map(|hash| Some(hash.into_string()))
        .map_err(|_| ErrorCode::Unavailable)
}

fn hash_token(value: &str) -> Result<[u8; 32], ErrorCode> {
    if value.len() != 64 || !value.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)) {
        return Err(ErrorCode::Invalid);
    }
    Ok(Sha256::digest(value.as_bytes()).into())
}

fn token() -> Result<String, ErrorCode> {
    let mut data = [0_u8; 32];
    getrandom::fill(&mut data).map_err(|_| ErrorCode::Unavailable)?;
    use std::fmt::Write;
    let mut value = String::with_capacity(64);
    for byte in data {
        write!(value, "{byte:02x}").unwrap();
    }
    Ok(value)
}

fn checked_text(text: &str, limit: usize) -> Result<String, ErrorCode> {
    let text = text.trim();
    if text.is_empty()
        || text.chars().count() > limit
        || text
            .chars()
            .any(|c| c.is_control() || matches!(c, '\u{202A}'..='\u{202E}' | '\u{2066}'..='\u{2069}'))
    {
        return Err(ErrorCode::Invalid);
    }
    Ok(text.to_owned())
}

fn unique_name(name: &str, members: &[Member], except: Option<&str>) -> String {
    let mut candidate = name.to_owned();
    let mut index = 2;
    while members
        .iter()
        .any(|member| Some(member.id.as_str()) != except && member.name.to_lowercase() == candidate.to_lowercase())
    {
        let suffix = format!(" ({index})");
        candidate = name.chars().take(32 - suffix.len()).collect();
        candidate.push_str(&suffix);
        index += 1;
    }
    candidate
}

pub(super) fn clock_ms() -> u64 {
    static EPOCH: LazyLock<(u64, Instant)> = LazyLock::new(|| {
        let epoch = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64;
        (epoch, Instant::now())
    });
    EPOCH.0 + EPOCH.1.elapsed().as_millis() as u64
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn expiring_a_disconnected_member_does_not_repeat_the_departure_notice() {
        let mut room = Room::new(
            Media {
                platform: Platform::Youtube,
                id: "dQw4w9WgXcQ".into(),
            },
            0,
            1,
        )
        .unwrap();
        let (sender, mut receiver) = mpsc::channel(1);
        room.members.push(Member {
            id: "guest".into(),
            name: "Guest".into(),
            avatar: None,
            credential: [0; 32],
            ip: None,
            connection: Some((
                1,
                Outbox {
                    sender,
                    cancel: Default::default(),
                },
            )),
            readiness: Readiness::Ready,
            offline_since: 0,
            pending_departure: false,
            typing_until: 0,
            last_chat: 0,
            seen: VecDeque::new(),
            sync: ParticipantSync::default(),
            last_recovery_hold: None,
            call_access: false,
        });

        receiver.close();
        room.sweep(100, 2 * DISCONNECT_GRACE);
        room.announce_disconnects(100 + DEPARTURE_NOTICE_DELAY - 1);
        assert!(room.history.is_empty());
        assert_eq!(room.members[0].readiness, Readiness::Disconnected);

        room.announce_disconnects(100 + DEPARTURE_NOTICE_DELAY);
        assert_eq!(room.history.len(), 1);
        assert_eq!(room.history[0].departed_name.as_deref(), Some("Guest"));

        room.sweep(100 + DISCONNECT_GRACE, 2 * DISCONNECT_GRACE);
        assert!(room.members.is_empty());
        assert_eq!(room.history.len(), 1);
    }

    #[test]
    fn adaptive_replay_avoids_transient_room_pauses_and_bounds_a_sustained_hold() {
        let replay = |mode| {
            let mut room = Room::new(
                Media {
                    platform: Platform::Youtube,
                    id: "dQw4w9WgXcQ".into(),
                },
                0,
                0,
            )
            .unwrap();
            room.sync_mode = Some(mode);
            room.host = "host".into();
            for name in ["host", "guest"] {
                room.members.push(Member {
                    id: name.into(),
                    name: name.into(),
                    avatar: None,
                    credential: [0; 32],
                    ip: None,
                    connection: None,
                    readiness: Readiness::Ready,
                    offline_since: 0,
                    pending_departure: false,
                    typing_until: 0,
                    last_chat: 0,
                    seen: VecDeque::new(),
                    sync: ParticipantSync::default(),
                    last_recovery_hold: None,
                    call_access: false,
                });
            }
            room.playback.intent = Intent::Play;
            room.reconcile(0, None, None);
            let stalls = [
                (2000, 400),
                (6000, 700),
                (10_000, 5200),
                (30_000, 300),
                (33_000, 500),
                (80_000, 20_000),
            ];
            let mut pauses = 0;
            let mut short_pauses = 0;
            let mut blocked_ms = 0;
            let mut blocked = false;
            for now in (0..105_000).step_by(100) {
                let stall = stalls.iter().find(|(at, duration)| now >= *at && now < at + duration);
                let readiness = if stall.is_some() {
                    Readiness::Buffering
                } else {
                    Readiness::Ready
                };
                if readiness != room.members[1].readiness {
                    room.members[1].readiness = readiness;
                    room.members[1].sync.buffering_since = stall.map(|(at, _)| *at);
                    room.reconcile(now, None, None);
                    room.advance_recovery(now);
                }
                if now % 1000 == 0 {
                    room.advance_recovery(now);
                }
                let now_blocked = room.playback.phase == PlaybackPhase::Blocked;
                if !blocked && now_blocked {
                    pauses += 1;
                    if stall.is_some_and(|(_, duration)| *duration < STALL_CONFIRM_MS) {
                        short_pauses += 1;
                    }
                }
                blocked_ms += u64::from(now_blocked) * 100;
                blocked = now_blocked;
            }
            (pauses, short_pauses, blocked_ms)
        };
        assert_eq!(replay(SyncMode::Strict), (6, 4, 27_100));
        assert_eq!(replay(SyncMode::Adaptive), (2, 0, 11_200));
        assert_eq!(replay(SyncMode::Continuous), (0, 0, 0));
    }

    #[test]
    fn timed_break_freezes_position_and_restores_the_previous_playback_intent() {
        let starts = 10 * MINUTE;
        let mut room = Room::new(
            Media {
                platform: Platform::Netflix,
                id: "81696435".into(),
            },
            8000,
            starts - 2000,
        )
        .unwrap();
        room.playback.intent = Intent::Play;
        room.playback.phase = PlaybackPhase::Playing;
        room.room_break = Some(RoomBreak {
            resume_playback: false,
            plan: BreakPlan {
                id: "break".into(),
                planner_id: "guest".into(),
                planner_name: "Guest".into(),
                delay_minutes: Some(10),
                end: BreakEnd::Timed { minutes: 5 },
                note: None,
                active: false,
                starts_at_ms: Some(starts),
                ends_at_ms: None,
            },
        });

        room.advance_break(starts - 1);
        assert!(!room.snapshot(starts - 1).break_plan.unwrap().active);
        room.advance_break(starts);
        let plan = room.snapshot(starts).break_plan.unwrap();
        assert!(plan.active);
        assert_eq!(plan.ends_at_ms, Some(starts + 5 * MINUTE));
        assert_eq!(room.playback.phase, PlaybackPhase::Paused);
        assert_eq!(room.position(starts + MINUTE), 10_000);

        room.advance_break(starts + 5 * MINUTE);
        assert!(room.room_break.is_none());
        assert_eq!(room.playback.intent, Intent::Play);
        assert_eq!(room.playback.position_ms, 10_000);
    }

    #[test]
    fn a_long_break_keeps_an_idle_room_open_until_the_break_ends() {
        let length = u64::from(MAX_BREAK_MINUTES) * MINUTE;
        let mut room = Room::new(
            Media {
                platform: Platform::Youtube,
                id: "dQw4w9WgXcQ".into(),
            },
            0,
            0,
        )
        .unwrap();
        room.room_break = Some(RoomBreak {
            resume_playback: false,
            plan: BreakPlan {
                id: "break".into(),
                planner_id: "host".into(),
                planner_name: "Host".into(),
                delay_minutes: Some(0),
                end: BreakEnd::Timed {
                    minutes: MAX_BREAK_MINUTES,
                },
                note: None,
                active: false,
                starts_at_ms: Some(0),
                ends_at_ms: None,
            },
        });
        room.start_break(0);

        assert!(!room.expired(length - 1));
        room.advance_break(length);
        assert!(room.room_break.is_none());
        assert!(!room.expired(length + IDLE_LIFETIME - 1));
        assert!(room.expired(length + IDLE_LIFETIME));
    }
}
