use super::protocol::*;
use crate::config::watch::Watch;
use laravel::db::{self, AnyConnection};
use laravel::prelude::Inject;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, VecDeque};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{Instant, SystemTime, UNIX_EPOCH};
use tokio::sync::{Semaphore, mpsc};

const START_DELAY: u64 = 325;
const DISCONNECT_GRACE: u64 = 90_000;

const IDLE_LIFETIME: u64 = 45 * 60 * 1000;
const INVITE_LIFETIME: u64 = 30 * 60 * 1000;
const MAX_ROOMS: usize = 128;
const CHAT_LIMIT: usize = 40;
const CHAT_LENGTH: usize = 400;
const MINUTE: u64 = 60_000;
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
    pub(super) extension_origins: Arc<Vec<String>>,
    chat_retention_ms: u64,
    storage: AnyConnection,
    persistence: Arc<tokio::sync::Mutex<()>>,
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
    credential: [u8; 32],
    #[serde(skip)]
    connection: Option<(u64, Outbox)>,
    #[serde(skip)]
    readiness: Readiness,
    #[serde(skip)]
    offline_since: u64,
    #[serde(skip)]
    typing_until: u64,
    #[serde(skip)]
    last_chat: u64,
    #[serde(skip)]
    seen: VecDeque<String>,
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
    playback: Playback,
    #[serde(default)]
    room_break: Option<RoomBreak>,
    members: Vec<Member>,
    host: String,
    serial: u64,
    #[serde(skip)]
    history: VecDeque<ChatMessage>,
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
        let rooms = Self {
            rooms: Arc::new(Mutex::new(BTreeMap::new())),
            connections: Arc::new(Semaphore::new(256)),
            extension_origins: Arc::new(
                policy
                    .extension_origins
                    .iter()
                    .map(|origin| origin.trim().to_owned())
                    .filter(|origin| !origin.is_empty())
                    .collect(),
            ),
            chat_retention_ms: policy.chat_retention_seconds.clamp(60, 3600) * 1_000,
            storage: storage.clone(),
            persistence: Arc::new(tokio::sync::Mutex::new(())),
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
            if !room.expired(now) {
                for member in &mut room.members {
                    member.readiness = Readiness::Disconnected;
                    member.offline_since = now;
                }
                room.playback.phase = PlaybackPhase::Blocked;
                room.playback.at_ms = now;
                room.playback.revision += 1;
                room.serial += 1;
                rooms.rooms.lock().unwrap().insert(room.id.clone(), room);
            }
        }
        Ok(rooms)
    }

    pub async fn flush(rooms: Inject<Self>) -> laravel::Result<()> {
        rooms.checkpoint().await
    }

    pub async fn advance_breaks(rooms: Inject<Self>) {
        let now = clock_ms();
        for room in rooms.rooms.lock().unwrap().values_mut() {
            if !room.expired(now) {
                room.advance_break(now);
            }
        }
    }

    async fn checkpoint(&self) -> laravel::Result<()> {
        let _writing = self.persistence.lock().await;
        let now = clock_ms();
        let checkpoints = {
            let mut rooms = self.rooms.lock().unwrap();
            rooms.retain(|_, room| {
                if room.expired(now) {
                    room.broadcast(Event::Closed {
                        reason: "Room expired.".into(),
                    });
                    return false;
                }
                room.sweep(now, self.chat_retention_ms);
                !room.members.is_empty()
            });
            rooms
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
                .collect::<Vec<_>>()
        };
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
                Ok(())
            })
            .await
    }

    pub(super) fn authenticate(
        &self,
        connection: u64,
        out: &Outbox,
        command: Command,
        now: u64,
    ) -> Result<Principal, ErrorCode> {
        let mut rooms = self.rooms.lock().unwrap();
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
                    if rooms.len() >= MAX_ROOMS {
                        return Err(ErrorCode::Capacity);
                    }
                    let room = Room::new(media, position_ms, now)?;
                    let id = room.id.clone();
                    rooms.insert(id.clone(), room);
                    id
                };
                (rooms.get_mut(&id).unwrap(), credential, Some(name))
            }
            Command::Join {
                credential,
                invite,
                name,
            } => {
                let credential = hash_token(&credential)?;
                let invite = hash_token(&invite)?;
                let name = checked_text(&name, 32)?;
                let room = rooms
                    .values_mut()
                    .find(|room| room.invitation_hash == Some(invite) && room.invite_until > now)
                    .ok_or(ErrorCode::Expired)?;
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
        let member_index = if let Some(index) = room.members.iter().position(|m| m.credential == credential) {
            index
        } else {
            let name = name.ok_or(ErrorCode::Unauthorized)?;
            if room.members.len() >= usize::from(room.settings.capacity) {
                return Err(ErrorCode::Capacity);
            }
            room.members.push(Member {
                id: token()?[..24].to_owned(),
                name: unique_name(&name, &room.members),
                credential,
                connection: None,
                readiness: Readiness::Initializing,
                offline_since: 0,
                typing_until: 0,
                last_chat: 0,
                seen: VecDeque::new(),
            });
            room.members.len() - 1
        };
        let member = &mut room.members[member_index];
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
        member.typing_until = 0;
        let participant = member.id.clone();
        let name = member.name.clone();
        if room.host.is_empty() {
            room.host.clone_from(&participant);
        }
        room.active = now;
        room.reconcile(now, None, None);
        room.serial += 1;
        room.prune_chat(now, self.chat_retention_ms);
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
        room.advance_break(now);
        let duplicate = room.members[index].seen.contains(&frame.id);
        let close = !duplicate && matches!(frame.command, Command::Close) && principal.participant == room.host;
        let result = if duplicate {
            Ok(())
        } else {
            room.apply(index, &frame, now, out, self.chat_retention_ms, &self.metrics)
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
            rooms.remove(&principal.room);
        }
    }

    fn affects_stored_access(&self, principal: &Principal, command: &Command, now: u64) -> bool {
        if !matches!(command, Command::Leave | Command::Remove { .. } | Command::Close) {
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
        let Some(member) = room.members.iter_mut().find(|m| {
            m.id == principal.participant && m.connection.as_ref().is_some_and(|(id, _)| *id == principal.connection)
        }) else {
            return;
        };
        member.connection = None;
        member.readiness = Readiness::Disconnected;
        member.offline_since = now;
        member.typing_until = 0;
        room.reconcile(now, None, None);
        room.changed(now);
    }

    pub(super) fn counts(&self) -> (usize, usize) {
        (
            self.rooms.lock().unwrap().len(),
            256 - self.connections.available_permits(),
        )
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
            playback: Playback {
                intent: Intent::Pause,
                phase: PlaybackPhase::Waiting,
                position_ms,
                at_ms: now,
                revision: 0,
                operation: None,
            },
            room_break: None,
            members: Vec::new(),
            host: String::new(),
            serial: 0,
            history: VecDeque::new(),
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

    fn reconcile(&mut self, now: u64, position: Option<u64>, operation: Option<String>) {
        let ready = self.members.iter().filter(|m| m.readiness == Readiness::Ready).count();
        let can_play = ready > 0 && (!self.settings.strict || ready == self.members.len());
        let moving = matches!(self.playback.phase, PlaybackPhase::Scheduled | PlaybackPhase::Playing);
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
                    now + START_DELAY
                } else {
                    now
                };
            }
            self.playback.phase = phase;
            self.playback.revision += 1;
            self.playback.operation = operation;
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
            Command::Sync => {
                let _ = out.try_send(encode(Event::State {
                    state: self.snapshot(now),
                }));
                return Ok(());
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
                if *readiness == Readiness::Buffering {
                    metrics.buffering_events.fetch_add(1, Ordering::Relaxed);
                    self.notice(format!("{name} is buffering."), now);
                }
                self.reconcile(now, None, None);
            }
            Command::Play { revision } | Command::Pause { revision } | Command::Seek { revision, .. } => {
                if self.settings.host_only && !host {
                    return Err(ErrorCode::Forbidden);
                }
                if *revision != self.playback.revision {
                    return Err(ErrorCode::Stale);
                }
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
                    }
                }
                self.reconcile(now, position, Some(frame.id.clone()));
                match frame.command {
                    Command::Play { .. } => self.notice(format!("{name} requested playback."), now),
                    Command::Pause { .. } => self.notice(format!("{name} paused playback."), now),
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
                for member in &mut self.members {
                    if member.connection.is_some() {
                        member.readiness = Readiness::Transition;
                    }
                }
                self.reconcile(now, Some(0), Some(frame.id.clone()));
            }
            Command::Settings { settings } if host => {
                if !(2..=16).contains(&settings.capacity)
                    || usize::from(settings.capacity) < self.members.len()
                    || !(15..=720).contains(&settings.lifetime_minutes)
                {
                    return Err(ErrorCode::Invalid);
                }
                self.settings = *settings;
                self.reconcile(now, None, None);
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
                self.active = now;
                let event = encode(Event::Reaction { emoji: *emoji });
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
                if !matches!(delay_minutes, None | Some(0 | 1 | 5 | 10 | 20))
                    || matches!(end, BreakEnd::Timed { minutes } if !matches!(minutes, 5 | 10 | 15 | 20))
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
                if !host && (plan.end != BreakEnd::Manual || plan.planner_id != member.id) {
                    return Err(ErrorCode::Forbidden);
                }
                if !plan.active {
                    return Err(ErrorCode::Invalid);
                }
                self.finish_break(now, BreakNoticeKind::Ended, plan.end == BreakEnd::UntilHostResumes);
            }
            Command::CancelBreak { break_id } if host => {
                self.break_for(break_id)?;
                self.finish_break(now, BreakNoticeKind::Cancelled, false);
            }
            Command::Settings { .. }
            | Command::Invite
            | Command::Revoke
            | Command::Transfer { .. }
            | Command::Remove { .. }
            | Command::CancelBreak { .. }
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
            self.finish_break(now, BreakNoticeKind::Ended, false);
        } else if !plan.active && plan.starts_at_ms.is_some_and(|at| at <= now) {
            self.start_break(now);
        } else {
            return;
        }
        self.changed(now);
    }

    fn expired(&self, now: u64) -> bool {
        now.saturating_sub(self.created) >= u64::from(self.settings.lifetime_minutes) * 60_000
            || now.saturating_sub(self.active) >= IDLE_LIFETIME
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
                member.connection = None;
                member.readiness = Readiness::Disconnected;
                member.offline_since = now;
                member.typing_until = 0;
                self.reconcile(now, None, None);
                self.changed(now);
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
        let member = self.members.remove(index);
        if let Some((_, sender)) = member.connection {
            let _ = sender.try_send(encode(Event::Closed { reason: reason.into() }));
        }
        self.notice(format!("{} left the room.", member.name), now);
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
                    readiness: m.readiness,
                    typing: now < m.typing_until,
                })
                .collect(),
            settings: self.settings,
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
        if let Ok(id) = token() {
            self.add_message(ChatMessage {
                id: id[..24].into(),
                participant_id: None,
                name: None,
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

#[cfg(test)]
mod tests {
    use super::*;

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
}

fn unique_name(name: &str, members: &[Member]) -> String {
    let mut candidate = name.to_owned();
    let mut index = 2;
    while members
        .iter()
        .any(|member| member.name.to_lowercase() == candidate.to_lowercase())
    {
        candidate = format!("{name} ({index})");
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
