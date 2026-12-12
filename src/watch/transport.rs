use super::protocol::*;
use super::rooms::{Outbox, Principal, Rooms, clock_ms};
use axum::Json;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{Html, IntoResponse, Response};
use laravel::context::Context;
use laravel::prelude::{Inject, Request};
use serde_json::json;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

const FRAME_LIMIT: usize = 4096;
const HEARTBEAT_TIMEOUT: Duration = Duration::from_secs(24);
const AUTH_TIMEOUT: Duration = Duration::from_secs(8);
static NEXT_CONNECTION: AtomicU64 = AtomicU64::new(1);

pub async fn capabilities(rooms: Inject<Rooms>) -> Response {
    let (room_count, connections) = rooms.counts();
    let metrics = &rooms.metrics;
    let drift_samples = metrics.drift_samples.load(Ordering::Relaxed);
    (
        [(header::CACHE_CONTROL, "no-store")],
        Json(json!({
            "service": "wogether", "version": VERSION, "sync_engine": ENGINE_VERSION, "websocket_path": "/api/watch/socket",
            "rooms": room_count, "connections": connections,
            "socket_errors": metrics.socket_errors.load(Ordering::Relaxed),
            "reconnects": metrics.reconnects.load(Ordering::Relaxed),
            "buffering_events": metrics.buffering_events.load(Ordering::Relaxed),
            "drift_samples": drift_samples,
            "mean_absolute_drift_ms": metrics.drift_total_ms.load(Ordering::Relaxed).checked_div(drift_samples)
        })),
    )
        .into_response()
}

pub async fn connect(
    rooms: Inject<Rooms>,
    headers: HeaderMap,
    upgrade: WebSocketUpgrade,
    request: Request,
) -> Response {
    let origin = headers.get(header::ORIGIN).and_then(|value| value.to_str().ok());
    if !origin.is_some_and(|origin| valid_origin(origin, &rooms.extension_origins)) {
        return StatusCode::FORBIDDEN.into_response();
    }
    if !headers
        .get(header::SEC_WEBSOCKET_PROTOCOL)
        .and_then(|value| value.to_str().ok())
        .is_some_and(|value| {
            value
                .split(',')
                .any(|item| matches!(item.trim(), SUBPROTOCOL | LEGACY_SUBPROTOCOL))
        })
    {
        return StatusCode::UPGRADE_REQUIRED.into_response();
    }
    let Ok(permit) = rooms.connections.clone().try_acquire_owned() else {
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    };
    let rooms = (*rooms).clone();
    let ip = request.ip().to_canonical();
    let context = Context::current().expect("handling a WebSocket request");
    upgrade
        .protocols([SUBPROTOCOL, LEGACY_SUBPROTOCOL])
        .max_frame_size(FRAME_LIMIT)
        .max_message_size(FRAME_LIMIT)
        .read_buffer_size(8 * 1024)
        .write_buffer_size(8 * 1024)
        .max_write_buffer_size(96 * 1024)
        .on_upgrade(move |socket| async move {
            let _permit = permit;
            context.scope(serve(socket, rooms, ip)).await;
        })
}

fn valid_origin(origin: &str, configured: &[String]) -> bool {
    if !configured.is_empty() {
        return configured.iter().any(|allowed| allowed == origin);
    }
    if let Some(id) = origin.strip_prefix("chrome-extension://") {
        return id.len() == 32 && id.bytes().all(|b| (b'a'..=b'p').contains(&b));
    }
    origin.strip_prefix("moz-extension://").is_some_and(|id| {
        id.len() == 36
            && id.bytes().enumerate().all(|(i, b)| {
                if matches!(i, 8 | 13 | 18 | 23) {
                    b == b'-'
                } else {
                    b.is_ascii_hexdigit()
                }
            })
    })
}

async fn serve(mut socket: WebSocket, rooms: Rooms, ip: std::net::IpAddr) {
    let id = NEXT_CONNECTION.fetch_add(1, Ordering::Relaxed);
    let cancel = CancellationToken::new();
    let (sender, mut queue) = mpsc::channel(24);
    let out = Outbox {
        sender,
        cancel: cancel.clone(),
    };
    let mut principal: Option<Principal> = None;
    let mut deadline = tokio::time::Instant::now() + AUTH_TIMEOUT;
    let mut quota = Quota::new(Instant::now());
    let mut invalid = 0;
    loop {
        tokio::select! {
            biased;
            _ = cancel.cancelled() => break,
            _ = tokio::time::sleep_until(deadline) => break,
            Some(payload) = queue.recv() => {
                let closes = payload.starts_with(r#"{"v":1,"event":{"type":"closed""#);
                let sent = tokio::time::timeout(Duration::from_secs(3),
                    socket.send(Message::Text(payload.as_ref().into()))).await;
                if !matches!(sent, Ok(Ok(()))) || closes { break; }
            }
            message = socket.recv() => {
                let text = match message {
                    Some(Ok(Message::Text(text))) => text,
                    Some(Ok(Message::Ping(_) | Message::Pong(_))) => continue,
                    Some(Err(error)) => {
                        rooms.metrics.socket_errors.fetch_add(1, Ordering::Relaxed);
                        tracing::debug!(%error, "WebSocket read failed");
                        break;
                    }
                    _ => break,
                };
                if !quota.take(Instant::now()) {
                    let _ = out.try_send(encode(Event::Error { id: None, code: ErrorCode::RateLimited }));
                    invalid += 1;
                    if invalid >= 4 { break; }
                    continue;
                }
                let frame: ClientFrame = match serde_json::from_str(&text) {
                    Ok(frame) => frame,
                    Err(_) => {
                        rooms.metrics.socket_errors.fetch_add(1, Ordering::Relaxed);
                        let _ = out.try_send(encode(Event::Error { id: None, code: ErrorCode::Invalid }));
                        invalid += 1;
                        if invalid >= 4 { break; }
                        continue;
                    }
                };
                if frame.id.is_empty() || frame.id.len() > 64
                    || !frame.id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-') { break; }
                if frame.v != VERSION {
                    let _ = out.try_send(encode(Event::Error { id: Some(frame.id), code: ErrorCode::Version }));
                    continue;
                }
                let now = clock_ms();
                if let Command::Ping { client_ms } = frame.command {
                    if principal.is_some() { deadline = tokio::time::Instant::now() + HEARTBEAT_TIMEOUT; }
                    let _ = out.try_send(encode(Event::Pong { client_ms, server_ms: now }));
                    continue;
                }
                if let Some(identity) = &principal {
                    deadline = tokio::time::Instant::now() + HEARTBEAT_TIMEOUT;
                    rooms.command(identity, frame, now, &out).await;
                    continue;
                }
                match rooms.authenticate(id, &out, frame.command, now, ip).await {
                    Ok(identity) => {
                        principal = Some(identity);
                        deadline = tokio::time::Instant::now() + HEARTBEAT_TIMEOUT;
                        let _ = out.try_send(encode(Event::Ack { id: frame.id, revision: None }));
                    }
                    Err(code) => {
                        let _ = out.try_send(encode(Event::Error { id: Some(frame.id), code }));
                        invalid += 1;
                        if invalid >= 4 { break; }
                    }
                }
            }
        }
    }
    if let Some(identity) = principal {
        rooms.disconnect(&identity, clock_ms());
    }
    let _ = tokio::time::timeout(Duration::from_millis(500), socket.send(Message::Close(None))).await;
}

struct Quota {
    updated: Instant,
    credits: f64,
}

impl Quota {
    fn new(now: Instant) -> Self {
        Self {
            updated: now,
            credits: 30.,
        }
    }
    fn take(&mut self, now: Instant) -> bool {
        self.credits = (self.credits + now.duration_since(self.updated).as_secs_f64() * 12.).min(30.);
        self.updated = now;
        if self.credits < 1. {
            return false;
        }
        self.credits -= 1.;
        true
    }
}

pub async fn join_page() -> Response {
    (
        [
            (header::CACHE_CONTROL, "no-store"),
            (header::REFERRER_POLICY, "no-referrer"),
            (
                header::CONTENT_SECURITY_POLICY,
                "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
            ),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        ],
        Html(include_str!("../../resources/views/join.html")),
    )
        .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn origin_policy_rejects_web_pages_and_honors_an_allowlist() {
        let extension = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";
        assert!(valid_origin(extension, &[]));
        assert!(valid_origin(
            "moz-extension://abc12345-1111-2222-3333-222222222222",
            &[]
        ));
        assert!(!valid_origin("https://www.youtube.com", &[]));
        assert!(!valid_origin("null", &[]));
        assert!(!valid_origin(
            extension,
            &["chrome-extension://bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb".into()]
        ));
    }

    #[test]
    fn quota_enforces_burst_and_recovery() {
        let now = Instant::now();
        let mut quota = Quota::new(now);
        for _ in 0..30 {
            assert!(quota.take(now));
        }
        assert!(!quota.take(now));
        assert!(quota.take(now + Duration::from_millis(100)));
    }
}
