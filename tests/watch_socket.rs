use app::watch::protocol::*;
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use futures_util::{SinkExt, StreamExt};
use laravel::testing::prelude::*;
use std::net::SocketAddr;
use std::time::{Duration, Instant};
use tokio::net::TcpStream;
use tokio_tungstenite::tungstenite::{Message, client::IntoClientRequest};
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream, connect_async};

const ORIGIN: &str = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";

struct Server {
    address: SocketAddr,
    task: tokio::task::JoinHandle<()>,
}

impl Server {
    async fn start() -> Self {
        Self::start_for(app::testing::configure().create()).await
    }

    async fn start_for(app: Application) -> Self {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        drop(listener);
        let task = tokio::spawn(async move {
            app.serve(address).await.unwrap();
        });
        tokio::time::timeout(Duration::from_secs(5), async {
            while TcpStream::connect(address).await.is_err() {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .unwrap();
        Self { address, task }
    }

    async fn client(&self) -> Client {
        let (socket, _) = connect_async(self.request(ORIGIN)).await.unwrap();
        Client(socket, 0)
    }

    async fn proxied_client(&self, ip: &str) -> Client {
        let mut request = self.request(ORIGIN);
        request.headers_mut().insert("X-Forwarded-For", ip.parse().unwrap());
        let (socket, _) = connect_async(request).await.unwrap();
        Client(socket, 0)
    }

    fn request(&self, origin: &str) -> tokio_tungstenite::tungstenite::http::Request<()> {
        let mut request = format!("ws://{}/api/watch/socket", self.address)
            .into_client_request()
            .unwrap();
        request.headers_mut().insert("Origin", origin.parse().unwrap());
        request
            .headers_mut()
            .insert("Sec-WebSocket-Protocol", SUBPROTOCOL.parse().unwrap());
        request
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        self.task.abort();
    }
}

struct Client(WebSocketStream<MaybeTlsStream<TcpStream>>, usize);

impl Client {
    async fn send(&mut self, command: Command) -> String {
        self.1 += 1;
        let id = format!("c-{}", self.1);
        self.send_id(&id, command).await;
        id
    }

    async fn send_id(&mut self, id: &str, command: Command) {
        let frame = ClientFrame {
            v: VERSION,
            id: id.into(),
            command,
        };
        self.0
            .send(Message::Text(serde_json::to_string(&frame).unwrap().into()))
            .await
            .unwrap();
    }

    async fn find<T>(&mut self, matcher: impl Fn(Event) -> Option<T>) -> T {
        tokio::time::timeout(Duration::from_secs(5), async {
            while let Some(frame) = self.0.next().await {
                if let Message::Text(frame) = frame.unwrap() {
                    let decoded: ServerFrame = serde_json::from_str(&frame).unwrap();
                    assert_eq!(decoded.v, VERSION);
                    if let Some(result) = matcher(decoded.event) {
                        return result;
                    }
                }
            }
            panic!("Socket closed before the expected event");
        })
        .await
        .expect("No matching frame")
    }

    async fn welcome(&mut self) -> (String, RoomState) {
        self.find(|event| match event {
            Event::Welcome {
                participant_id, state, ..
            } => Some((participant_id, state)),
            _ => None,
        })
        .await
    }

    async fn state(&mut self, condition: impl Fn(&RoomState) -> bool) -> RoomState {
        self.find(|event| match event {
            Event::State { state } if condition(&state) => Some(state),
            _ => None,
        })
        .await
    }

    async fn error(&mut self, expected: ErrorCode) {
        self.find(|event| match event {
            Event::Error { code, .. } if code == expected => Some(()),
            _ => None,
        })
        .await;
    }

    async fn ready(&mut self, media: &Media, readiness: Readiness) {
        self.send(Command::Ready {
            media: media.clone(),
            readiness,
        })
        .await;
    }

    async fn server_time(&mut self) -> u64 {
        self.send(Command::Ping { client_ms: 42 }).await;
        self.find(|event| match event {
            Event::Pong {
                client_ms: 42,
                server_ms,
            } => Some(server_ms),
            _ => None,
        })
        .await
    }
}

fn media() -> Media {
    Media {
        platform: Platform::Youtube,
        id: "jNQXAC9IVRw".into(),
    }
}

async fn create(client: &mut Client, name: &str, credential: &str) -> (String, RoomState) {
    client
        .send(Command::Create {
            credential: credential.into(),
            name: name.into(),
            media: media(),
            position_ms: 0,
        })
        .await;
    client.welcome().await
}

async fn invite(client: &mut Client) -> String {
    client.send(Command::Invite).await;
    client
        .find(|event| match event {
            Event::Invite { token, .. } => Some(token),
            _ => None,
        })
        .await
}

#[tokio::test]
async fn room_profiles_update_live_without_changing_playback_or_membership() {
    let server = Server::start().await;
    let mut host = server.client().await;
    let (host_id, initial) = create(&mut host, "Host", &"a".repeat(64)).await;
    assert_eq!(initial.profile_enabled, Some(true));
    let mut guest = server.client().await;
    guest
        .send(Command::UpdateProfile {
            name: "Unknown".into(),
            avatar: Some(Avatar::Quby),
        })
        .await;
    guest.error(ErrorCode::Unauthorized).await;
    guest
        .send(Command::Join {
            invite: invite(&mut host).await,
            credential: "b".repeat(64),
            name: "Guest".into(),
            password: None,
        })
        .await;
    let (guest_id, joined) = guest.welcome().await;
    guest
        .send(Command::UpdateProfile {
            name: "   ".into(),
            avatar: Some(Avatar::Quby),
        })
        .await;
    guest.error(ErrorCode::Invalid).await;
    guest
        .send(Command::UpdateProfile {
            name: "  Host  ".into(),
            avatar: Some(Avatar::Quby),
        })
        .await;
    let updated = host
        .state(|state| {
            state
                .participants
                .iter()
                .any(|member| member.id == guest_id && member.name == "Host (2)" && member.avatar == Some(Avatar::Quby))
        })
        .await;
    assert_eq!(updated.host_id, host_id);
    assert_eq!(updated.playback.revision, joined.playback.revision);
    assert!(
        updated
            .participants
            .iter()
            .any(|member| member.id == host_id && member.name == "Host" && member.avatar.is_none())
    );

    let mut resumed = server.client().await;
    resumed
        .send(Command::Resume {
            credential: "b".repeat(64),
            room_id: joined.id,
        })
        .await;
    let (id, state) = resumed.welcome().await;
    assert_eq!(id, guest_id);
    assert!(
        state
            .participants
            .iter()
            .any(|member| member.id == guest_id && member.name == "Host (2)" && member.avatar == Some(Avatar::Quby))
    );
    resumed
        .send(Command::UpdateProfile {
            name: "Movie Scout".into(),
            avatar: None,
        })
        .await;
    let cleared = host
        .state(|state| {
            state
                .participants
                .iter()
                .any(|member| member.id == guest_id && member.name == "Movie Scout" && member.avatar.is_none())
        })
        .await;
    assert_eq!(cleared.playback.revision, joined.playback.revision);
}

fn video_capabilities() -> SyncCapabilities {
    SyncCapabilities {
        precise_position_read: true,
        precise_seek: true,
        playback_rate_control: true,
        buffer_metrics: true,
        frame_metrics: true,
        scheduled_playback: true,
        playback_state_observation: true,
        advertisement_detection: true,
        remote_control_only: false,
    }
}

#[tokio::test]
async fn adaptive_sync_confirms_risk_and_cannot_resume_a_manual_pause() {
    let server = Server::start().await;
    let mut host = server.client().await;
    let (_, initial) = create(&mut host, "Host", &"a".repeat(64)).await;
    assert_eq!(initial.sync_engine, Some(ENGINE_VERSION));
    assert_eq!(initial.sync_mode, Some(SyncMode::Strict));
    let mut guest = server.client().await;
    guest
        .send(Command::Join {
            invite: invite(&mut host).await,
            credential: "b".repeat(64),
            name: "Guest".into(),
            password: None,
        })
        .await;
    let (guest_id, _) = guest.welcome().await;
    guest
        .send(Command::SyncMode {
            mode: SyncMode::Adaptive,
        })
        .await;
    guest.error(ErrorCode::Forbidden).await;
    host.send(Command::SyncMode {
        mode: SyncMode::Adaptive,
    })
    .await;
    guest
        .send(Command::SyncProfile {
            engine: ENGINE_VERSION,
            capabilities: video_capabilities(),
        })
        .await;
    host.ready(&media(), Readiness::Ready).await;
    guest.ready(&media(), Readiness::Ready).await;
    let ready = host
        .state(|state| {
            state.sync_mode == Some(SyncMode::Adaptive)
                && state.participants.len() == 2
                && state
                    .participants
                    .iter()
                    .all(|member| member.readiness == Readiness::Ready)
        })
        .await;
    host.send(Command::Play {
        revision: ready.playback.revision,
    })
    .await;
    let playing = host
        .state(|state| state.playback.phase == PlaybackPhase::Scheduled)
        .await
        .playback;
    tokio::time::sleep(Duration::from_millis(350)).await;
    guest.ready(&media(), Readiness::Buffering).await;
    let transient = host
        .state(|state| {
            state
                .participants
                .iter()
                .any(|member| member.id == guest_id && member.readiness == Readiness::Buffering)
        })
        .await;
    assert_eq!(transient.playback.revision, playing.revision);
    guest.ready(&media(), Readiness::Ready).await;

    let at = guest.server_time().await;
    guest
        .send(Command::SyncHealth {
            revision: playing.revision,
            observed_at_ms: at,
            risk: true,
            confidence: 101,
            timing: None,
        })
        .await;
    guest.error(ErrorCode::Invalid).await;
    guest
        .send(Command::SyncHealth {
            revision: playing.revision,
            observed_at_ms: at - 5000,
            risk: true,
            confidence: 90,
            timing: None,
        })
        .await;
    guest
        .send(Command::SyncHealth {
            revision: playing.revision,
            observed_at_ms: at,
            risk: true,
            confidence: 90,
            timing: None,
        })
        .await;
    guest.send(Command::Sync).await;
    let one = guest
        .state(|state| state.playback.phase == PlaybackPhase::Playing)
        .await;
    assert_eq!(one.recovery_pause, None);
    tokio::time::sleep(Duration::from_millis(800)).await;
    let at = guest.server_time().await;
    guest
        .send(Command::SyncHealth {
            revision: playing.revision,
            observed_at_ms: at,
            risk: true,
            confidence: 90,
            timing: None,
        })
        .await;
    let paused = host.state(|state| state.recovery_pause == Some(true)).await;
    assert_eq!(paused.playback.phase, PlaybackPhase::Blocked);
    assert_eq!(paused.playback.intent, Intent::Play);
    host.send(Command::Pause {
        revision: paused.playback.revision,
    })
    .await;
    let paused = host
        .state(|state| state.playback.intent == Intent::Pause && state.playback.revision > paused.playback.revision)
        .await;
    guest.ready(&media(), Readiness::Buffering).await;
    guest.ready(&media(), Readiness::Ready).await;
    let recovered = host.state(|state| state.serial >= paused.serial + 2).await;
    assert_eq!(recovered.playback.phase, PlaybackPhase::Paused);
    assert_eq!(recovered.playback.revision, paused.playback.revision);
}

#[tokio::test]
async fn continuous_sync_preserves_the_timeline_and_companions_do_not_block_strict_room_readiness() {
    let server = Server::start().await;
    let mut host = server.client().await;
    create(&mut host, "Host", &"c".repeat(64)).await;
    let mut guest = server.client().await;
    guest
        .send(Command::Join {
            invite: invite(&mut host).await,
            name: "Guest".into(),
            credential: "d".repeat(64),
            password: None,
        })
        .await;
    let (guest_id, _) = guest.welcome().await;
    host.send(Command::SyncMode {
        mode: SyncMode::Continuous,
    })
    .await;
    host.ready(&media(), Readiness::Ready).await;
    let ready = host
        .state(|state| {
            state.sync_mode == Some(SyncMode::Continuous)
                && state
                    .participants
                    .iter()
                    .any(|member| member.readiness == Readiness::Ready)
        })
        .await;
    host.send(Command::Play {
        revision: ready.playback.revision,
    })
    .await;
    let scheduled = host
        .state(|state| state.playback.phase == PlaybackPhase::Scheduled)
        .await;
    guest.ready(&media(), Readiness::Buffering).await;
    let uninterrupted = host
        .state(|state| {
            state
                .participants
                .iter()
                .any(|member| member.id == guest_id && member.readiness == Readiness::Buffering)
        })
        .await;
    assert_eq!(uninterrupted.playback.revision, scheduled.playback.revision);
    assert_eq!(uninterrupted.playback.at_ms, scheduled.playback.at_ms);

    guest
        .send(Command::SyncProfile {
            engine: ENGINE_VERSION,
            capabilities: SyncCapabilities {
                remote_control_only: true,
                ..video_capabilities()
            },
        })
        .await;
    guest.error(ErrorCode::Invalid).await;
    let profile = guest
        .send(Command::SyncProfile {
            engine: ENGINE_VERSION,
            capabilities: SyncCapabilities {
                precise_position_read: false,
                precise_seek: false,
                playback_rate_control: false,
                buffer_metrics: false,
                frame_metrics: false,
                scheduled_playback: false,
                playback_state_observation: false,
                advertisement_detection: false,
                remote_control_only: true,
            },
        })
        .await;
    guest
        .find(|event| matches!(event, Event::Ack { id, .. } if id == profile).then_some(()))
        .await;
    host.send(Command::SyncMode { mode: SyncMode::Strict }).await;
    let strict = host.state(|state| state.sync_mode == Some(SyncMode::Strict)).await;
    assert_eq!(strict.playback.revision, scheduled.playback.revision);
    assert!(strict.settings.strict);
}

#[tokio::test]
async fn negotiated_player_and_network_timing_changes_the_authoritative_start_window() {
    let server = Server::start().await;
    let mut host = server.client().await;
    create(&mut host, "Host", &"e".repeat(64)).await;
    host.send(Command::SyncProfile {
        engine: ENGINE_VERSION,
        capabilities: video_capabilities(),
    })
    .await;
    host.ready(&media(), Readiness::Ready).await;
    let ready = host
        .state(|state| state.participants[0].readiness == Readiness::Ready)
        .await;
    let at = host.server_time().await;
    host.send(Command::SyncHealth {
        revision: ready.playback.revision,
        observed_at_ms: at,
        risk: false,
        confidence: 0,
        timing: Some(SyncTiming {
            rtt_ms: 500,
            jitter_ms: 100,
            uncertainty_ms: 250,
            command_ms: 200,
            hidden: true,
        }),
    })
    .await;
    host.send(Command::Play {
        revision: ready.playback.revision,
    })
    .await;
    let scheduled = host
        .state(|state| state.playback.phase == PlaybackPhase::Scheduled)
        .await;
    let observed = host.server_time().await;
    assert!(scheduled.playback.at_ms >= observed + 850);
    assert!(scheduled.playback.at_ms <= observed + 1_200);
}

#[tokio::test]
async fn call_access_is_private_to_an_authenticated_room_member() {
    let app = app::testing::configure()
        .with_envs([
            ("WATCH_CALL_URL", "wss://rtc.example.com"),
            ("WATCH_CALL_API_KEY", "test-key"),
            ("WATCH_CALL_API_SECRET", "test-credential"),
        ])
        .create();
    let server = Server::start_for(app).await;
    let mut host = server.client().await;
    let mut guest = server.client().await;
    guest.send(Command::CallAccess).await;
    guest.error(ErrorCode::Unauthorized).await;
    let (_, state) = create(&mut host, "Host", &"a".repeat(64)).await;
    assert_eq!(state.calls_enabled, Some(true));
    guest
        .send(Command::Join {
            invite: invite(&mut host).await,
            credential: "b".repeat(64),
            name: "Guest".into(),
            password: None,
        })
        .await;
    let (member, _) = guest.welcome().await;
    let id = guest.send(Command::CallAccess).await;
    let token = guest
        .find(|event| match event {
            Event::CallAccess {
                id: response,
                url,
                token,
            } if response == id => {
                assert_eq!(url, "wss://rtc.example.com/");
                Some(token)
            }
            _ => None,
        })
        .await;
    let claims = URL_SAFE_NO_PAD.decode(token.split('.').nth(1).unwrap()).unwrap();
    let claims: serde_json::Value = serde_json::from_slice(&claims).unwrap();
    assert_eq!(claims["sub"], member);
    assert_eq!(claims["video"]["room"], format!("wogether-{}", state.id));
    assert_eq!(claims["video"]["roomJoin"], true);
    assert_eq!(claims["video"]["canPublishData"], false);
    assert!(claims["video"]["roomAdmin"].is_null());
    assert!(
        tokio::time::timeout(
            Duration::from_millis(150),
            host.find(|event| { matches!(event, Event::CallAccess { .. }).then_some(()) })
        )
        .await
        .is_err()
    );
}

#[tokio::test]
async fn guests_receive_reactions_and_breaks_that_only_planners_or_hosts_manage() {
    let server = Server::start().await;
    let mut host = server.client().await;
    let mut guest = server.client().await;
    let (_, created) = create(&mut host, "Host", &"a".repeat(64)).await;
    guest
        .send(Command::Join {
            password: None,
            credential: "b".repeat(64),
            invite: invite(&mut host).await,
            name: "Guest".into(),
        })
        .await;
    let (guest_id, _) = guest.welcome().await;
    host.ready(&created.media, Readiness::Ready).await;
    guest.ready(&created.media, Readiness::Ready).await;

    for text in ["hello", "🔥🔥", "1", "🇹", "👍\u{200D}", "🍿 "] {
        guest
            .send(Command::React {
                emoji: ReactionEmoji(text.into()),
            })
            .await;
        guest.error(ErrorCode::Invalid).await;
    }
    let reactions = ["party", "🍿", "👍🏽", "❤️‍🔥", "🏳️‍🌈", "🇹🇷", "#️⃣", "🏴󠁧󠁢󠁳󠁣󠁴󠁿", "party"].map(|text| ReactionEmoji(text.into()));
    for emoji in reactions.clone() {
        guest.send(Command::React { emoji }).await;
    }
    for recipient in [&mut host, &mut guest] {
        for expected in &reactions {
            let emoji = recipient
                .find(|event| match event {
                    Event::Reaction { emoji } => Some(emoji),
                    _ => None,
                })
                .await;
            assert_eq!(&emoji, expected);
        }
    }

    guest
        .send(Command::ScheduleBreak {
            delay_minutes: Some(10),
            end: BreakEnd::Timed { minutes: 15 },
            note: Some("Tea and snacks".into()),
        })
        .await;
    let plan = host
        .find(|event| match event {
            Event::BreakNotice {
                kind: BreakNoticeKind::Scheduled,
                plan,
            } => Some(plan),
            _ => None,
        })
        .await;
    assert_eq!(plan.planner_id, guest_id);
    assert_eq!(plan.delay_minutes, Some(10));
    assert_eq!(plan.note.as_deref(), Some("Tea and snacks"));
    assert_eq!(plan.end, BreakEnd::Timed { minutes: 15 });
    guest.send(Command::CancelBreak { break_id: plan.id }).await;
    host.find(|event| {
        matches!(
            event,
            Event::BreakNotice {
                kind: BreakNoticeKind::Cancelled,
                ..
            }
        )
        .then_some(())
    })
    .await;

    for (delay_minutes, minutes) in [(Some(121), 10), (Some(5), 0), (Some(5), 121)] {
        host.send(Command::ScheduleBreak {
            delay_minutes,
            end: BreakEnd::Timed { minutes },
            note: None,
        })
        .await;
        host.error(ErrorCode::Invalid).await;
    }
    host.send(Command::ScheduleBreak {
        delay_minutes: Some(7),
        end: BreakEnd::Timed { minutes: 45 },
        note: None,
    })
    .await;
    let plan = guest
        .find(|event| match event {
            Event::BreakNotice {
                kind: BreakNoticeKind::Scheduled,
                plan,
            } if plan.end == BreakEnd::Timed { minutes: 45 } => Some(plan),
            _ => None,
        })
        .await;
    assert_eq!(plan.delay_minutes, Some(7));
    guest
        .send(Command::StartBreak {
            break_id: plan.id.clone(),
        })
        .await;
    guest.error(ErrorCode::Forbidden).await;
    guest
        .send(Command::CancelBreak {
            break_id: plan.id.clone(),
        })
        .await;
    guest.error(ErrorCode::Forbidden).await;
    host.send(Command::CancelBreak { break_id: plan.id }).await;
    guest
        .find(|event| {
            matches!(
                event,
                Event::BreakNotice {
                    kind: BreakNoticeKind::Cancelled,
                    ..
                }
            )
            .then_some(())
        })
        .await;

    guest
        .send(Command::ScheduleBreak {
            delay_minutes: None,
            end: BreakEnd::UntilHostResumes,
            note: None,
        })
        .await;
    let pending = host
        .state(|state| {
            state
                .break_plan
                .as_ref()
                .is_some_and(|plan| plan.delay_minutes.is_none())
        })
        .await;
    let plan = pending.break_plan.unwrap();
    assert!(plan.starts_at_ms.is_none());
    guest
        .send(Command::StartBreak {
            break_id: plan.id.clone(),
        })
        .await;
    let active = host
        .state(|state| state.break_plan.as_ref().is_some_and(|plan| plan.active))
        .await;
    assert_eq!(active.playback.intent, Intent::Pause);
    guest.send(Command::EndBreak { break_id: plan.id }).await;
    guest.error(ErrorCode::Forbidden).await;
    host.send(Command::Play {
        revision: active.playback.revision,
    })
    .await;
    host.state(|state| state.break_plan.is_none() && state.playback.intent == Intent::Play)
        .await;

    guest
        .send(Command::ScheduleBreak {
            delay_minutes: Some(0),
            end: BreakEnd::Timed { minutes: 20 },
            note: None,
        })
        .await;
    let active = host
        .state(|state| state.break_plan.as_ref().is_some_and(|plan| plan.active))
        .await;
    assert_eq!(active.playback.intent, Intent::Pause);
    guest
        .send(Command::EndBreak {
            break_id: active.break_plan.unwrap().id,
        })
        .await;
    host.state(|state| state.break_plan.is_none() && state.playback.intent == Intent::Play)
        .await;
}

#[tokio::test]
async fn two_connections_coordinate_strict_playback_and_restore_a_guest() {
    let server = Server::start().await;
    let mut host = server.client().await;
    let mut guest = server.client().await;
    let (host_id, created) = create(&mut host, "Host", &"a".repeat(64)).await;
    let token = invite(&mut host).await;
    guest
        .send(Command::Join {
            password: None,
            credential: "b".repeat(64),
            name: "Guest".into(),
            invite: token,
        })
        .await;
    let (guest_id, joined) = guest.welcome().await;
    assert_eq!(joined.id, created.id);
    assert_eq!(joined.host_id, host_id);

    host.ready(&media(), Readiness::Ready).await;
    guest.ready(&media(), Readiness::Ready).await;
    let state = host
        .state(|state| {
            state.participants.len() == 2
                && state
                    .participants
                    .iter()
                    .all(|member| member.readiness == Readiness::Ready)
        })
        .await;
    let revision = state.playback.revision;
    let sample = Instant::now();
    let play = host.send(Command::Play { revision }).await;
    let playing = guest
        .state(|state| state.playback.phase == PlaybackPhase::Scheduled)
        .await;
    assert_eq!(playing.playback.operation.as_deref(), Some(play.as_str()));
    eprintln!(
        "Two-client playback command to remote state: {:.2} ms",
        sample.elapsed().as_secs_f64() * 1000.
    );
    guest
        .send(Command::Seek {
            revision,
            position_ms: 12_000,
        })
        .await;
    guest.error(ErrorCode::Stale).await;

    guest.ready(&media(), Readiness::Buffering).await;
    let blocked = host.state(|state| state.playback.phase == PlaybackPhase::Blocked).await;
    assert_eq!(blocked.playback.intent, Intent::Play);
    host.ready(&media(), Readiness::Buffering).await;
    let blocked = host
        .state(|state| {
            state.serial > blocked.serial
                && state
                    .participants
                    .iter()
                    .all(|member| member.readiness == Readiness::Buffering)
        })
        .await;
    guest.ready(&media(), Readiness::Ready).await;
    let waiting = host.state(|state| state.serial > blocked.serial).await;
    assert_eq!(waiting.playback.phase, PlaybackPhase::Blocked);
    host.send(Command::Pause {
        revision: waiting.playback.revision,
    })
    .await;
    let paused = guest.state(|state| state.playback.intent == Intent::Pause).await;
    host.ready(&media(), Readiness::Ready).await;
    let stayed = guest.state(|state| state.serial > paused.serial).await;
    assert_eq!(stayed.playback.phase, PlaybackPhase::Paused);

    let seek = guest
        .send(Command::Seek {
            revision: stayed.playback.revision,
            position_ms: 57_000,
        })
        .await;
    let sought = host.state(|state| state.playback.position_ms == 57_000).await;
    guest
        .send_id(
            &seek,
            Command::Seek {
                revision: stayed.playback.revision,
                position_ms: 99_000,
            },
        )
        .await;
    guest
        .find(|event| match event {
            Event::Ack {
                id,
                revision: Some(revision),
            } if id == seek && revision == sought.playback.revision => Some(()),
            _ => None,
        })
        .await;
    let sample = Instant::now();
    guest
        .send(Command::Chat {
            body: "Hello 🔍".into(),
        })
        .await;
    host.find(|event| match event {
        Event::Chat { message }
            if message.participant_id.as_deref() == Some(&guest_id) && message.body == "Hello 🔍" =>
        {
            Some(())
        }
        _ => None,
    })
    .await;
    eprintln!(
        "Two-client chat to remote delivery: {:.2} ms",
        sample.elapsed().as_secs_f64() * 1000.
    );

    drop(guest);
    let disconnected = host
        .state(|state| {
            state
                .participants
                .iter()
                .any(|member| member.id == guest_id && member.readiness == Readiness::Disconnected)
        })
        .await;
    host.find(|event| match event {
        Event::Chat { message } if message.departed_name.as_deref() == Some("Guest") => {
            assert_eq!(message.body, "Guest left the room.");
            assert_eq!(message.participant_id, None);
            Some(())
        }
        _ => None,
    })
    .await;
    let mut guest = server.client().await;
    guest
        .send(Command::Resume {
            credential: "b".repeat(64),
            room_id: created.id,
        })
        .await;
    let (attached, resumed) = guest.welcome().await;
    assert_eq!(attached, guest_id);
    assert!(resumed.serial > disconnected.serial);
    assert_eq!(resumed.playback.position_ms, 57_000);
    host.send(Command::Leave).await;
    guest
        .find(|event| match event {
            Event::Chat { message } if message.departed_name.as_deref() == Some("Host") => {
                assert_eq!(message.body, "Host left the room.");
                Some(())
            }
            _ => None,
        })
        .await;
    let transferred = guest.state(|state| state.host_id == guest_id).await;
    assert_eq!(transferred.participants.len(), 1);
}

#[tokio::test]
async fn private_invites_permissions_origins_and_input_are_enforced() {
    let server = Server::start().await;
    let error = connect_async(server.request("https://example.com")).await.unwrap_err();
    assert!(matches!(error, tokio_tungstenite::tungstenite::Error::Http(response) if response.status() == 403));
    let mut host = server.client().await;
    let (_, room) = create(&mut host, "Host", &"a".repeat(64)).await;
    let stale_token = invite(&mut host).await;
    let revoked = host.send(Command::Revoke).await;
    host.find(|event| match event {
        Event::Ack { id, .. } if id == revoked => Some(()),
        _ => None,
    })
    .await;
    let mut guest = server.client().await;
    guest
        .send(Command::Join {
            password: None,
            credential: "b".repeat(64),
            name: "Guest".into(),
            invite: stale_token,
        })
        .await;
    guest.error(ErrorCode::Expired).await;
    guest
        .send(Command::Resume {
            credential: "c".repeat(64),
            room_id: room.id,
        })
        .await;
    guest.error(ErrorCode::Unauthorized).await;
    guest.0.send(Message::Text("invalid JSON".into())).await.unwrap();
    guest.error(ErrorCode::Invalid).await;
    let token = invite(&mut host).await;
    guest
        .send(Command::Join {
            password: None,
            credential: "b".repeat(64),
            name: "Guest".into(),
            invite: token,
        })
        .await;
    let (_, joined) = guest.welcome().await;
    guest.send(Command::Close).await;
    guest.error(ErrorCode::Forbidden).await;
    host.send(Command::Settings {
        settings: Settings {
            host_only: true,
            ..Settings::default()
        },
    })
    .await;
    let settings = guest.state(|state| state.settings.host_only).await;
    guest
        .send(Command::Play {
            revision: settings.playback.revision,
        })
        .await;
    guest.error(ErrorCode::Forbidden).await;
    guest.send(Command::Chat { body: "x".repeat(401) }).await;
    guest.error(ErrorCode::Invalid).await;
    host.send(Command::Close).await;
    guest
        .find(|event| matches!(event, Event::Closed { .. }).then_some(()))
        .await;
    assert_eq!(joined.playback.intent, Intent::Pause);
}

#[tokio::test]
async fn disney_rooms_accept_only_canonical_play_ids() {
    let server = Server::start().await;
    let disney = |id: &str| Media {
        platform: Platform::Disney,
        id: id.into(),
    };
    for id in [
        "86E14FDB-3841-4282-AD38-07C8C4AAB4B6",
        "86e14fdb38414282ad3807c8c4aab4b6",
        "entity-86e14fdb-3841-4282-ad38-07c8c4aab4b6",
        "86e14fdb-3841-4282-ad38-07c8c4aab4bg",
    ] {
        let mut client = server.client().await;
        client
            .send(Command::Create {
                credential: "a".repeat(64),
                name: "Host".into(),
                media: disney(id),
                position_ms: 0,
            })
            .await;
        client.error(ErrorCode::Invalid).await;
    }
    let mut host = server.client().await;
    let media = disney("86e14fdb-3841-4282-ad38-07c8c4aab4b6");
    host.send(Command::Create {
        credential: "a".repeat(64),
        name: "Host".into(),
        media: media.clone(),
        position_ms: 7_200_000,
    })
    .await;
    let (_, room) = host.welcome().await;
    assert_eq!(room.media, media);
    assert_eq!(room.playback.position_ms, 7_200_000);
}

#[tokio::test]
#[ignore = "local load measurement"]
async fn local_loopback_load() {
    let server = Server::start().await;
    let mut rooms = Vec::new();
    for room_index in 0..16 {
        let mut host = server.client().await;
        create(&mut host, "Host", &format!("{:064x}", room_index * 4 + 1)).await;
        let token = invite(&mut host).await;
        let mut members = vec![host];
        for member in 1..4 {
            let mut guest = server.client().await;
            guest
                .send(Command::Join {
                    password: None,
                    credential: format!("{:064x}", room_index * 4 + member + 1),
                    name: format!("Guest {member}"),
                    invite: token.clone(),
                })
                .await;
            guest.welcome().await;
            members.push(guest);
        }
        for client in &mut members {
            client.ready(&media(), Readiness::Ready).await;
        }
        members[0]
            .state(|state| {
                state
                    .participants
                    .iter()
                    .all(|member| member.readiness == Readiness::Ready)
            })
            .await;
        rooms.push(members);
    }

    let duration = std::env::var("WATCH_LOAD_SECONDS")
        .ok()
        .and_then(|value| value.parse().ok())
        .unwrap_or(12);
    let start = Instant::now();
    let mut tasks = tokio::task::JoinSet::new();
    for mut members in rooms {
        tasks.spawn(async move {
            let (host, guests) = members.split_first_mut().unwrap();
            let mut latency = Vec::new();
            while start.elapsed() < Duration::from_secs(duration) {
                let sample = Instant::now();
                host.send(Command::Chat {
                    body: "Local load measurement".into(),
                })
                .await;
                for guest in &mut *guests {
                    guest
                        .find(|event| match event {
                            Event::Chat { message } if message.body == "Local load measurement" => Some(()),
                            _ => None,
                        })
                        .await;
                    latency.push(sample.elapsed().as_secs_f64() * 1_000.);
                    guest.send(Command::Ping { client_ms: 1 }).await;
                }
                tokio::time::sleep(Duration::from_millis(675)).await;
            }
            host.send(Command::Close).await;
            for guest in guests {
                guest
                    .find(|event| matches!(event, Event::Closed { .. }).then_some(()))
                    .await;
            }
            latency
        });
    }

    let mut latency = Vec::new();
    while let Some(result) = tasks.join_next().await {
        latency.extend(result.unwrap());
    }
    latency.sort_by(f64::total_cmp);
    let percentile = |fraction: f64| latency[((latency.len() - 1) as f64 * fraction) as usize];
    eprintln!(
        "64 connections, 16 rooms, {:.2} s, {} chat deliveries, {:.1} deliveries/s, p50 {:.2} ms, p95 {:.2} ms, max {:.2} ms",
        start.elapsed().as_secs_f64(),
        latency.len(),
        latency.len() as f64 / start.elapsed().as_secs_f64(),
        percentile(0.5),
        percentile(0.95),
        latency.last().unwrap(),
    );
}

#[tokio::test]
async fn a_process_restart_restores_a_checkpoint_and_expires_old_invitations() {
    use std::process::{Child, Command as Process, Stdio};

    struct ChildGuard(Child);
    impl Drop for ChildGuard {
        fn drop(&mut self) {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }

    let data = tempfile::tempdir().unwrap();
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let address = listener.local_addr().unwrap();
    drop(listener);
    let database = format!("sqlite://{}/watch.sqlite?mode=rwc", data.path().display());
    let process = |args: &[&str]| {
        Process::new(env!("CARGO_BIN_EXE_wogether"))
            .args(args)
            .envs([
                ("DB_CONNECTION", "sqlite"),
                ("DATABASE_URL", &database),
                ("APP_ENV", "testing"),
                ("APP_DEBUG", "false"),
                ("APP_KEY", "base64:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="),
                ("SESSION_DRIVER", "memory"),
                ("CACHE_STORE", "memory"),
                ("WATCH_EXTENSION_ORIGINS", ORIGIN),
            ])
            .stdout(Stdio::null())
            .spawn()
            .unwrap()
    };
    assert!(
        process(&["migrate", "--force", "--no-interaction"])
            .wait()
            .unwrap()
            .success()
    );
    let port = address.port().to_string();
    let serve = || ChildGuard(process(&["serve", "--host", "127.0.0.1", "--port", &port]));
    let test_handle = Server {
        address,
        task: tokio::spawn(std::future::pending()),
    };
    let wait = || async {
        tokio::time::timeout(Duration::from_secs(5), async {
            while TcpStream::connect(address).await.is_err() {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .unwrap();
    };

    let first = serve();
    wait().await;
    let mut host = test_handle.client().await;
    let (host_id, state) = create(&mut host, "Host", &"e".repeat(64)).await;
    let token = invite(&mut host).await;
    host.send(Command::Seek {
        revision: state.playback.revision,
        position_ms: 13_500,
    })
    .await;
    host.state(|state| state.playback.position_ms == 13_500).await;
    tokio::time::sleep(Duration::from_millis(4500)).await;
    drop(first);

    let _second = serve();
    wait().await;
    let mut guest = test_handle.client().await;
    guest
        .send(Command::Join {
            password: None,
            credential: "f".repeat(64),
            name: "Guest".into(),
            invite: token,
        })
        .await;
    guest.error(ErrorCode::Expired).await;
    let mut host = test_handle.client().await;
    host.send(Command::Resume {
        credential: "e".repeat(64),
        room_id: state.id,
    })
    .await;
    let (resumed_id, resumed) = host.welcome().await;
    assert_eq!(resumed_id, host_id);
    assert_eq!(resumed.playback.position_ms, 13_500);
    assert_eq!(resumed.playback.intent, Intent::Pause);
}

#[tokio::test]
async fn protected_invites_require_the_password_and_only_hosts_can_change_it() {
    let server = Server::start().await;
    let mut host = server.client().await;
    let mut guest = server.client().await;
    let (_, room) = create(&mut host, "Host", &"a".repeat(64)).await;
    let token = invite(&mut host).await;
    host.send(Command::SetPassword {
        password: Some("screening-room".into()),
    })
    .await;
    host.state(|state| state.password_required == Some(true)).await;

    for (password, expected) in [
        (None, ErrorCode::PasswordRequired),
        (Some("another-password"), ErrorCode::IncorrectPassword),
    ] {
        guest
            .send(Command::Join {
                invite: token.clone(),
                credential: "b".repeat(64),
                name: "Guest".into(),
                password: password.map(str::to_owned),
            })
            .await;
        guest.error(expected).await;
    }

    guest
        .send(Command::Join {
            invite: token.clone(),
            credential: "b".repeat(64),
            name: "Guest".into(),
            password: Some("screening-room".into()),
        })
        .await;
    assert_eq!(guest.welcome().await.1.id, room.id);
    guest.send(Command::SetPassword { password: None }).await;
    guest.error(ErrorCode::Forbidden).await;

    host.send(Command::SetPassword { password: None }).await;
    host.state(|state| state.password_required == Some(false)).await;
    let mut other_guest = server.client().await;
    other_guest
        .send(Command::Join {
            invite: token,
            credential: "c".repeat(64),
            name: "Other guest".into(),
            password: None,
        })
        .await;
    assert_eq!(other_guest.welcome().await.1.id, room.id);
}

const OPERATOR_PASSWORD: &str = "test-operator-password";

fn with_admin_and_proxy() -> Application {
    app::testing::configure()
        .with_envs([
            ("WATCH_ADMIN_PASSWORD", OPERATOR_PASSWORD),
            ("WATCH_TRUSTED_PROXIES", "127.0.0.1"),
        ])
        .create()
}

#[laravel::test(app = with_admin_and_proxy)]
async fn the_operator_can_moderate_active_connections_and_review_archived_watch_time(app: Application) {
    let server = Server::start_for(app.clone()).await;
    let mut host = server.proxied_client("203.0.113.9").await;
    let mut guest = server.proxied_client("198.51.100.4").await;
    let (_, room) = create(&mut host, "Room host", &"a".repeat(64)).await;
    let invite = invite(&mut host).await;
    guest
        .send(Command::Join {
            invite: invite.clone(),
            credential: "b".repeat(64),
            name: "Banned guest".into(),
            password: None,
        })
        .await;
    guest.welcome().await;

    // Installations without WATCH_ADMIN_USERNAME keep the default operator name.
    let login = app
        .post("/admin/login")
        .form([("username", "admin"), ("password", OPERATOR_PASSWORD)])
        .await;
    login.assert_redirect_to("/admin");
    let detail = format!("/admin/rooms/{}", room.id);
    app.get(&detail)
        .with_cookies_from(&login)
        .await
        .assert_ok()
        .assert_see("203.0.113.9")
        .assert_see("198.51.100.4");
    app.post(format!("{detail}/password"))
        .with_cookies_from(&login)
        .form([("password", "moderated-room")])
        .await
        .assert_redirect_to(&detail);
    host.state(|state| state.password_required == Some(true)).await;
    app.get(&detail)
        .with_cookies_from(&login)
        .await
        .assert_ok()
        .assert_see("Şifreli")
        .assert_dont_see("moderated-room");
    app.post("/admin/bans")
        .with_cookies_from(&login)
        .form([("ip", "198.51.100.4"), ("reason", "Spam")])
        .await
        .assert_redirect_to("/admin/bans");
    guest
        .find(|event| matches!(event, Event::Closed { .. }).then_some(()))
        .await;

    let mut banned = server.proxied_client("198.51.100.4").await;
    banned
        .send(Command::Join {
            invite,
            credential: "c".repeat(64),
            name: "Banned guest".into(),
            password: None,
        })
        .await;
    banned.error(ErrorCode::Banned).await;

    host.ready(&room.media, Readiness::Ready).await;
    let ready = host
        .state(|state| state.participants.len() == 1 && state.participants[0].readiness == Readiness::Ready)
        .await;
    host.send(Command::Seek {
        revision: ready.playback.revision,
        position_ms: 3_600_000,
    })
    .await;
    host.state(|state| state.playback.position_ms == 3_600_000).await;
    host.ready(&room.media, Readiness::Ready).await;
    let seek = host
        .state(|state| state.participants[0].readiness == Readiness::Ready)
        .await;
    host.send(Command::Play {
        revision: seek.playback.revision,
    })
    .await;
    let moving = host
        .state(|state| state.playback.phase == PlaybackPhase::Scheduled)
        .await;
    tokio::time::sleep(Duration::from_millis(1500)).await;
    host.send(Command::Pause {
        revision: moving.playback.revision,
    })
    .await;
    host.state(|state| state.playback.phase == PlaybackPhase::Paused).await;

    app.post(format!("{detail}/close"))
        .with_cookies_from(&login)
        .await
        .assert_redirect_to(&detail);
    app.get(&detail)
        .with_cookies_from(&login)
        .await
        .assert_ok()
        .assert_see("Kapalı")
        .assert_see("Anonim katılımcı")
        .assert_dont_see("Room host")
        .assert_dont_see("Banned guest")
        .assert_dont_see("203.0.113.9")
        .assert_dont_see("198.51.100.4")
        .assert_see("jNQXAC9IVRw")
        .assert_see("1 sn")
        .assert_dont_see("1 sa");
    app.get("/admin/history/rooms?ip=198.51.100.4")
        .with_cookies_from(&login)
        .await
        .assert_ok()
        .assert_dont_see(&detail);
}

#[tokio::test]
async fn readiness_changes_keep_a_seek_current_and_chat_shows_the_jump() {
    let server = Server::start().await;
    let mut host = server.client().await;
    let mut guest = server.client().await;
    create(&mut host, "Host", &"a".repeat(64)).await;
    let token = invite(&mut host).await;
    guest
        .send(Command::Join {
            password: None,
            credential: "b".repeat(64),
            name: "Guest".into(),
            invite: token,
        })
        .await;
    guest.welcome().await;
    host.ready(&media(), Readiness::Ready).await;
    guest.ready(&media(), Readiness::Ready).await;
    let ready = host
        .state(|state| {
            state.participants.len() == 2
                && state
                    .participants
                    .iter()
                    .all(|member| member.readiness == Readiness::Ready)
        })
        .await;
    let play = host
        .send(Command::Play {
            revision: ready.playback.revision,
        })
        .await;
    let playing = guest
        .state(|state| state.playback.operation.as_deref() == Some(play.as_str()))
        .await;

    host.ready(&media(), Readiness::Buffering).await;
    guest
        .state(|state| state.playback.revision > playing.playback.revision)
        .await;
    guest
        .send(Command::Seek {
            revision: playing.playback.revision,
            position_ms: 3_725_000,
        })
        .await;
    host.find(|event| match event {
        Event::Chat { message }
            if message.participant_id.is_none() && message.body == "Guest moved playback from 0:00 to 1:02:05." =>
        {
            Some(())
        }
        _ => None,
    })
    .await;
    guest.state(|state| state.playback.position_ms == 3_725_000).await;

    host.send(Command::Pause {
        revision: playing.playback.revision,
    })
    .await;
    host.error(ErrorCode::Stale).await;
}
