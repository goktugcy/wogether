use std::net::IpAddr;

use laravel::hash::Password;
use laravel::prelude::*;
use laravel::session::Session;
use laravel::time::Timestamp;
use laravel::view::View;
use serde_json::{Value, json};

use crate::watch::protocol::{Media, Platform, Readiness, Settings};
use crate::watch::{RoomRecord, Rooms, ServerSettings};

#[laravel::query]
pub struct RoomsQuery {
    #[default = 1]
    page: u32,
    ip: Option<IpAddr>,
}

pub async fn index(rooms: Inject<Rooms>, Query(query): Query<RoomsQuery>) -> laravel::Result<Response> {
    if query.page > 1 {
        let ip_query = query
            .ip
            .map(|ip| format!("&ip={}", ip.to_canonical()))
            .unwrap_or_default();
        return Ok(Redirect::to(format!("/admin/history/rooms?page={}{ip_query}", query.page)).into_response());
    }
    if let Some(ip) = query.ip {
        return Ok(Redirect::to(format!("/admin/rooms?ip={}", ip.to_canonical())).into_response());
    }

    let active = rooms.active_rooms();
    let totals = rooms.history_totals(&active).await?;
    let connected = active
        .iter()
        .flat_map(|room| &room.participants)
        .filter(|member| member.connected)
        .count();
    let recent = rooms.recent_watches(&active).await?;
    let total = recent.iter().map(|watch| watch.entry.watched_ms).sum::<u64>();
    let mut end = 0;
    let platforms = [Platform::Netflix, Platform::Youtube, Platform::Disney].map(|platform| {
        let watched = recent
            .iter()
            .filter(|watch| watch.entry.media.platform == platform)
            .map(|watch| watch.entry.watched_ms)
            .sum::<u64>();
        end += (watched * 100).checked_div(total).unwrap_or(0);
        let (key, name, _) = platform_details(&platform);
        json!({ "key": key, "name": name, "watched": duration(watched), "end": end })
    });
    Ok(view(
        "admin.dashboard",
        data! {
            section => "overview",
            live_count => active.len(), connected, total_rooms => totals.rooms,
            total_watched => duration(totals.watched_ms),
            retention => rooms.server_settings().history_retention_days,
            active => active.iter().take(5).map(room_card).collect::<Vec<_>>(),
            recent => recent.iter().take(5).map(watch_card).collect::<Vec<_>>(),
            sample_count => recent.len(), platforms
        },
    )
    .into_response())
}

pub async fn rooms(rooms: Inject<Rooms>, Query(query): Query<RoomsQuery>) -> View {
    let ip = query.ip.map(|ip| ip.to_canonical());
    let active = rooms.active_rooms();
    let rows = active
        .iter()
        .filter(|room| ip.is_none_or(|ip| room.participants.iter().any(|member| member.ip == Some(ip))))
        .map(room_card)
        .collect::<Vec<_>>();
    view(
        "admin.rooms",
        data! {
            section => "rooms", rows, ip => ip.map(|ip| ip.to_string()), live_count => active.len()
        },
    )
}

pub async fn watch_history(rooms: Inject<Rooms>) -> laravel::Result<View> {
    let recent = rooms.recent_watches(&rooms.active_rooms()).await?;
    Ok(view(
        "admin.watch_history",
        data! {
            section => "history",
            recent => recent.iter().map(watch_card).collect::<Vec<_>>()
        },
    ))
}

pub async fn room_history(rooms: Inject<Rooms>, Query(query): Query<RoomsQuery>) -> laravel::Result<View> {
    let page = query.page.max(1);
    let ip = query.ip.map(|ip| ip.to_canonical());
    let history = rooms.room_history(page, ip).await?;
    Ok(view(
        "admin.room_history",
        data! {
            section => "history", rows => history.iter().take(25).map(room_card).collect::<Vec<_>>(),
            retention => rooms.server_settings().history_retention_days,
            page, previous => (page > 1).then(|| page - 1),
            next => (history.len() > 25).then(|| page.saturating_add(1)),
            ip => ip.map(|ip| ip.to_string()), ip_query => ip.map(|ip| format!("&ip={ip}")).unwrap_or_default()
        },
    ))
}

pub async fn bans(rooms: Inject<Rooms>, session: Session, Query(query): Query<RoomsQuery>) -> View {
    let bans = rooms
        .ip_bans()
        .iter()
        .map(|ban| {
            json!({
                "ip": ban.ip.to_string(), "reason": ban.reason, "created": date(ban.created_at_ms)
            })
        })
        .collect::<Vec<_>>();
    let status: Option<String> = session.get("status");
    view(
        "admin.bans",
        data! {
            section => "bans", bans, status, ip => query.ip.map(|ip| ip.to_canonical().to_string())
        },
    )
}

pub async fn settings(rooms: Inject<Rooms>, session: Session) -> View {
    let status: Option<String> = session.get("status");
    view(
        "admin.settings",
        data! { section => "settings", settings => rooms.server_settings(), status },
    )
}

pub async fn show(rooms: Inject<Rooms>, session: Session, Params(id): Params<String>) -> laravel::Result<View> {
    let Some(room) = rooms.room_record(&id).await? else {
        laravel::abort!(404);
    };
    let participants = room
        .participants
        .iter()
        .map(|member| {
            json!({
                "id": member.id, "name": member.name, "ip": member.ip.map(|ip| ip.to_string()),
                "joined": date(member.joined_at_ms), "seen": date(member.last_seen_at_ms),
                "connected": member.connected, "connected_time": duration(member.connected_ms),
                "watched": duration(member.watched_ms), "host": member.id == room.host_id,
                "readiness": readiness(member.readiness),
            })
        })
        .collect::<Vec<_>>();
    let history = room
        .history
        .iter()
        .rev()
        .map(|item| {
            json!({
                "media": media(&item.media), "started": date(item.started_at_ms),
                "ended": item.ended_at_ms.map(date), "watched": duration(item.watched_ms),
            })
        })
        .collect::<Vec<_>>();
    let status: Option<String> = session.get("status");
    Ok(view(
        "admin.room",
        data! {
            section => if room.closed_at_ms.is_some() { "history" } else { "rooms" },
            room => room_card(&room), participants, history, status,
            created => date(room.created_at_ms), closed => room.closed_at_ms.map(date),
            reason => room.close_reason.as_deref(), settings => room.settings
        },
    ))
}

#[laravel::input]
#[validate(anyone)]
pub struct BanForm {
    #[validate(required)]
    ip: String,
    #[validate(max_length(160))]
    reason: Option<String>,
}

pub async fn store_ban(rooms: Inject<Rooms>, form: Valid<BanForm>) -> laravel::Result<Redirect> {
    let Ok(ip) = form.ip.trim().parse::<IpAddr>() else {
        laravel::abort!(422);
    };
    if ip.is_unspecified() {
        laravel::abort!(422);
    }
    let reason = form.reason.as_deref().unwrap_or_default().trim().to_owned();
    rooms.ban_ip(ip, reason).await?;
    Ok(Redirect::to("/admin/bans").with("status", "IP adresi engellendi."))
}

#[laravel::input]
#[validate(anyone)]
pub struct UnbanForm {
    #[validate(required)]
    ip: String,
}

pub async fn destroy_ban(rooms: Inject<Rooms>, form: Valid<UnbanForm>) -> laravel::Result<Redirect> {
    let Ok(ip) = form.ip.trim().parse::<IpAddr>() else {
        laravel::abort!(422);
    };
    rooms.unban_ip(ip).await?;
    Ok(Redirect::to("/admin/bans").with("status", "IP engeli kaldırıldı."))
}

#[laravel::input]
#[validate(anyone)]
pub struct ServerForm {
    allow_room_creation: bool,
    max_rooms: u16,
    room_capacity: u8,
    room_lifetime_minutes: u16,
    strict_playback: bool,
    host_only: bool,
    history_retention_days: u16,
    chat_retention_seconds: u64,
}

pub async fn update(rooms: Inject<Rooms>, form: Valid<ServerForm>) -> laravel::Result<Redirect> {
    rooms
        .update_server_settings(ServerSettings {
            allow_room_creation: form.allow_room_creation,
            max_rooms: form.max_rooms,
            room_capacity: form.room_capacity,
            room_lifetime_minutes: form.room_lifetime_minutes,
            strict_playback: form.strict_playback,
            host_only: form.host_only,
            history_retention_days: form.history_retention_days,
            chat_retention_seconds: form.chat_retention_seconds,
        })
        .await?;
    Ok(Redirect::to("/admin/settings").with("status", "Sunucu ayarları kaydedildi."))
}

#[laravel::input]
#[validate(anyone)]
pub struct RoomForm {
    strict: bool,
    host_only: bool,
    capacity: u8,
    lifetime_minutes: u16,
}

pub async fn update_room(
    rooms: Inject<Rooms>,
    Params(id): Params<String>,
    form: Valid<RoomForm>,
) -> laravel::Result<Redirect> {
    rooms
        .admin_room_settings(
            &id,
            Settings {
                strict: form.strict,
                host_only: form.host_only,
                capacity: form.capacity,
                lifetime_minutes: form.lifetime_minutes,
            },
        )
        .await?;
    Ok(room_redirect(&id, "Oda ayarları kaydedildi."))
}

#[laravel::input]
#[validate(anyone)]
pub struct PasswordForm {
    #[validate(required)]
    password: Password,
}

pub async fn update_password(
    rooms: Inject<Rooms>,
    Params(id): Params<String>,
    form: Valid<PasswordForm>,
) -> laravel::Result<Redirect> {
    rooms.admin_room_password(&id, Some(form.password.as_str())).await?;
    Ok(room_redirect(&id, "Oda şifresi güncellendi."))
}

pub async fn destroy_password(rooms: Inject<Rooms>, Params(id): Params<String>) -> laravel::Result<Redirect> {
    rooms.admin_room_password(&id, None).await?;
    Ok(room_redirect(&id, "Oda şifresi kaldırıldı."))
}

pub async fn destroy_room(rooms: Inject<Rooms>, Params(id): Params<String>) -> laravel::Result<Redirect> {
    rooms.admin_close_room(&id).await?;
    Ok(room_redirect(&id, "Oda kapatıldı."))
}

pub async fn destroy_participant(
    rooms: Inject<Rooms>,
    Params((id, participant)): Params<(String, String)>,
) -> laravel::Result<Redirect> {
    rooms.admin_remove_participant(&id, &participant).await?;
    Ok(room_redirect(&id, "Katılımcı odadan çıkarıldı."))
}

fn room_redirect(id: &str, status: &str) -> Redirect {
    Redirect::to(format!("/admin/rooms/{id}")).with("status", status)
}

fn room_card(room: &RoomRecord) -> Value {
    json!({
        "id": room.id, "media": media(&room.media), "open": room.closed_at_ms.is_none(),
        "members": room.participants.len(), "connected": room.participants.iter().filter(|member| member.connected).count(),
        "updated": date(room.updated_at_ms), "watched": duration(room.watched_ms),
        "protected": room.password_required,
    })
}

fn watch_card(watch: &crate::watch::RecentWatch) -> Value {
    json!({
        "room" : watch.room_id,
        "media": media(&watch.entry.media),
        "watch_date": date(watch.activity_ms),
        "watched": duration(watch.entry.watched_ms)
    })
}

fn platform_details(platform: &Platform) -> (&'static str, &'static str, &'static str) {
    match platform {
        Platform::Netflix => ("netflix", "Netflix", "https://www.netflix.com/watch/"),
        Platform::Youtube => ("youtube", "YouTube", "https://www.youtube.com/watch?v="),
        Platform::Disney => ("disney", "Disney+", "https://www.disneyplus.com/play/"),
    }
}

fn media(media: &Media) -> Value {
    let (key, platform, path) = platform_details(&media.platform);
    json!({ "key": key, "platform": platform, "id": media.id, "url": format!("{path}{}", media.id) })
}

fn readiness(readiness: Readiness) -> &'static str {
    match readiness {
        Readiness::Initializing => "Başlatılıyor",
        Readiness::Ready => "Hazır",
        Readiness::Buffering => "Yükleniyor",
        Readiness::Seeking => "Konum değiştiriliyor",
        Readiness::Advertisement => "Reklamda",
        Readiness::Transition => "Geçişte",
        Readiness::PlaybackError => "Oynatma hatası",
        Readiness::Disconnected => "Çevrimdışı",
    }
}

fn date(ms: u64) -> String {
    Timestamp::from_millisecond(ms as i64)
        .map(|time| time.strftime("%d.%m.%Y %H:%M:%S").to_string())
        .unwrap_or_else(|_| "—".into())
}

fn duration(ms: u64) -> String {
    let seconds = ms / 1000;
    if seconds >= 3600 {
        format!(
            "{} sa {:02} dk {:02} sn",
            seconds / 3600,
            seconds / 60 % 60,
            seconds % 60
        )
    } else if seconds >= 60 {
        format!("{} dk {:02} sn", seconds / 60, seconds % 60)
    } else {
        format!("{seconds} sn")
    }
}
