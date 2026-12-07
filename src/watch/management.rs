use super::protocol::{Media, Readiness, Settings};
use laravel::db::{self, AnyConnection, AnyTransaction};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::net::IpAddr;

#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(default)]
pub struct ServerSettings {
    pub allow_room_creation: bool,
    pub max_rooms: u16,
    pub room_capacity: u8,
    pub room_lifetime_minutes: u16,
    pub strict_playback: bool,
    pub host_only: bool,
    pub history_retention_days: u16,
    pub chat_retention_seconds: u64,
}

impl Default for ServerSettings {
    fn default() -> Self {
        let room = Settings::default();
        Self {
            allow_room_creation: true,
            max_rooms: 128,
            room_capacity: room.capacity,
            room_lifetime_minutes: room.lifetime_minutes,
            strict_playback: room.strict,
            host_only: room.host_only,
            history_retention_days: 30,
            chat_retention_seconds: 900,
        }
    }
}

impl ServerSettings {
    pub(super) fn for_room(self) -> Settings {
        Settings {
            strict: self.strict_playback,
            host_only: self.host_only,
            capacity: self.room_capacity,
            lifetime_minutes: self.room_lifetime_minutes,
        }
    }

    pub fn valid(self) -> bool {
        (1..=128).contains(&self.max_rooms)
            && (2..=16).contains(&self.room_capacity)
            && (15..=720).contains(&self.room_lifetime_minutes)
            && (1..=365).contains(&self.history_retention_days)
            && (60..=3600).contains(&self.chat_retention_seconds)
    }
}

#[derive(Clone, Serialize, Deserialize)]
pub struct IpBan {
    pub ip: IpAddr,
    pub reason: String,
    pub created_at_ms: u64,
}

#[derive(Clone, Default, Serialize, Deserialize)]
pub(super) struct Usage {
    pub at_ms: u64,
    pub watched_ms: u64,
    pub media: Vec<MediaHistory>,
    pub participants: BTreeMap<String, ParticipantHistory>,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct MediaHistory {
    pub media: Media,
    pub started_at_ms: u64,
    pub ended_at_ms: Option<u64>,
    #[serde(default)]
    pub last_watched_at_ms: Option<u64>,
    pub watched_ms: u64,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct ParticipantHistory {
    pub id: String,
    pub name: String,
    pub ip: Option<IpAddr>,
    pub joined_at_ms: u64,
    pub last_seen_at_ms: u64,
    pub connected_ms: u64,
    pub watched_ms: u64,
    pub readiness: Readiness,
    pub connected: bool,
}

impl ParticipantHistory {
    /// A closed room keeps how long each participant watched, but not who they were.
    pub(super) fn forget(&mut self) {
        self.name.clear();
        self.ip = None;
    }
}

#[derive(Clone, Serialize, Deserialize)]
pub struct RoomRecord {
    pub id: String,
    pub media: Media,
    pub host_id: String,
    pub created_at_ms: u64,
    pub updated_at_ms: u64,
    pub closed_at_ms: Option<u64>,
    pub close_reason: Option<String>,
    pub password_required: bool,
    pub settings: Settings,
    pub watched_ms: u64,
    pub participants: Vec<ParticipantHistory>,
    pub history: Vec<MediaHistory>,
}

#[derive(Serialize)]
pub struct HistoryTotals {
    pub rooms: u64,
    pub watched_ms: u64,
}

pub(super) async fn settings(storage: &AnyConnection, fallback: ServerSettings) -> laravel::Result<ServerSettings> {
    let row = db::query!(
        storage,
        "SELECT settings FROM watch_server_settings WHERE id = 'server'"
    )
    .select_one()
    .await?;
    let Some(row) = row else {
        return Ok(fallback);
    };
    let value: String = row.try_get("settings")?;
    Ok(serde_json::from_str::<ServerSettings>(&value)
        .ok()
        .filter(|value| value.valid())
        .unwrap_or(fallback))
}

pub(super) async fn save_settings(storage: &AnyConnection, settings: ServerSettings) -> laravel::Result<()> {
    let value = serde_json::to_string(&settings).expect("server settings serialize");
    db::query!(storage, "INSERT INTO watch_server_settings (id, settings) VALUES ('server', {value}) ON CONFLICT (id) DO UPDATE SET settings = excluded.settings").insert().await?;
    Ok(())
}

pub(super) async fn load_bans(storage: &AnyConnection) -> laravel::Result<BTreeMap<IpAddr, IpBan>> {
    let mut bans = BTreeMap::new();
    for row in db::query!(storage, "SELECT ip, reason, created_at_ms FROM watch_ip_bans")
        .select()
        .await?
    {
        let ip: String = row.try_get("ip")?;
        if let Ok(ip) = ip.parse::<IpAddr>() {
            let ip = ip.to_canonical();
            bans.insert(
                ip,
                IpBan {
                    ip,
                    reason: row.try_get("reason")?,
                    created_at_ms: row.try_get::<i64>("created_at_ms")? as u64,
                },
            );
        }
    }
    Ok(bans)
}

pub(super) async fn put_ban(storage: &AnyConnection, ban: &IpBan) -> laravel::Result<()> {
    let ip = ban.ip.to_string();
    let reason = &ban.reason;
    let created_at = ban.created_at_ms as i64;
    db::query!(storage, "INSERT INTO watch_ip_bans (ip, reason, created_at_ms) VALUES ({ip}, {reason}, {created_at}) ON CONFLICT (ip) DO UPDATE SET reason = excluded.reason, created_at_ms = excluded.created_at_ms").insert().await?;
    Ok(())
}

pub(super) async fn delete_ban(storage: &AnyConnection, ip: IpAddr) -> laravel::Result<()> {
    let ip = ip.to_string();
    db::query!(storage, "DELETE FROM watch_ip_bans WHERE ip = {ip}")
        .delete()
        .await?;
    Ok(())
}

pub(super) async fn write_history(
    tx: &mut AnyTransaction<'_>,
    records: &[RoomRecord],
    cutoff: u64,
) -> laravel::Result<()> {
    struct Row<'a> {
        id: &'a str,
        updated_at_ms: i64,
        watched_ms: i64,
        record: String,
    }
    for batch in records.chunks(100) {
        let rows = batch
            .iter()
            .map(|record| Row {
                id: &record.id,
                updated_at_ms: record.updated_at_ms as i64,
                watched_ms: record.watched_ms as i64,
                record: serde_json::to_string(record).expect("room history serializes"),
            })
            .collect::<Vec<_>>();
        db::query!(&mut *tx, "INSERT INTO watch_room_history (id, updated_at_ms, watched_ms, record) VALUES {...rows(id, updated_at_ms, watched_ms, record)} ON CONFLICT (id) DO UPDATE SET updated_at_ms = excluded.updated_at_ms, watched_ms = excluded.watched_ms, record = excluded.record").insert().await?;
    }
    let cutoff = cutoff as i64;
    db::query!(
        &mut *tx,
        "DELETE FROM watch_room_history WHERE updated_at_ms < {cutoff}"
    )
    .delete()
    .await?;
    Ok(())
}

/// Removes names and IP addresses from rooms that aren't open, including records that predate this rule or a room
/// whose checkpoint was lost.
pub(super) async fn forget_closed_participants(storage: &AnyConnection, open: &[String]) -> laravel::Result<()> {
    let rows = db::query!(storage, "SELECT record FROM watch_room_history WHERE EXISTS (SELECT 1 FROM json_each(record, '$.participants') WHERE json_extract(value, '$.ip') IS NOT NULL OR json_extract(value, '$.name') != '')").select().await?;
    for row in rows {
        let value: String = row.try_get("record")?;
        let Ok(mut record) = serde_json::from_str::<RoomRecord>(&value) else {
            continue;
        };
        if open.contains(&record.id) {
            continue;
        }
        record.participants.iter_mut().for_each(ParticipantHistory::forget);
        let id = &record.id;
        let value = serde_json::to_string(&record).expect("room history serializes");
        db::query!(
            storage,
            "UPDATE watch_room_history SET record = {value} WHERE id = {id}"
        )
        .update()
        .await?;
    }
    Ok(())
}

pub(super) async fn history_page(
    storage: &AnyConnection,
    page: u32,
    cutoff: u64,
    ip: Option<IpAddr>,
) -> laravel::Result<Vec<RoomRecord>> {
    let offset = i64::from(page.saturating_sub(1)) * 25;
    let cutoff = cutoff as i64;
    let rows = if let Some(ip) = ip {
        let ip = ip.to_string();
        db::query!(storage, "SELECT record FROM watch_room_history WHERE updated_at_ms >= {cutoff} AND EXISTS (SELECT 1 FROM json_each(record, '$.participants') WHERE json_extract(value, '$.ip') = {ip}) ORDER BY updated_at_ms DESC, id DESC LIMIT 26 OFFSET {offset}").select().await?
    } else {
        db::query!(storage, "SELECT record FROM watch_room_history WHERE updated_at_ms >= {cutoff} ORDER BY updated_at_ms DESC, id DESC LIMIT 26 OFFSET {offset}").select().await?
    };
    let mut records = Vec::with_capacity(rows.len());
    for row in rows {
        let value: String = row.try_get("record")?;
        if let Ok(record) = serde_json::from_str(&value) {
            records.push(record);
        }
    }
    Ok(records)
}

pub struct RecentWatch {
    pub room_id: String,
    pub entry: MediaHistory,
    pub activity_ms: u64,
}

pub(super) async fn recent_watches(storage: &AnyConnection, cutoff: u64) -> laravel::Result<Vec<RecentWatch>> {
    let cutoff = cutoff as i64;
    let rows = db::query!(
        storage,
        "SELECT watch_room_history.id, item.value AS entry, COALESCE(json_extract(item.value, '$.last_watched_at_ms'), json_extract(item.value, '$.ended_at_ms'), updated_at_ms) AS activity_ms
         FROM watch_room_history, json_each(record, '$.history') AS item
         WHERE updated_at_ms >= {cutoff} AND json_extract(item.value, '$.watched_ms') > 0
         ORDER BY activity_ms DESC LIMIT 12"
    ).select().await?;
    let mut watches = Vec::with_capacity(rows.len());
    for row in rows {
        let entry: String = row.try_get("entry")?;
        if let Ok(entry) = serde_json::from_str(&entry) {
            watches.push(RecentWatch {
                room_id: row.try_get("id")?,
                entry,
                activity_ms: row.try_get::<i64>("activity_ms")? as u64,
            });
        }
    }
    Ok(watches)
}

pub(super) async fn room_record(storage: &AnyConnection, id: &str, cutoff: u64) -> laravel::Result<Option<RoomRecord>> {
    let cutoff = cutoff as i64;
    let row = db::query!(
        storage,
        "SELECT record FROM watch_room_history WHERE id = {id} AND updated_at_ms >= {cutoff}"
    )
    .select_one()
    .await?;
    let Some(row) = row else {
        return Ok(None);
    };
    let value: String = row.try_get("record")?;
    Ok(serde_json::from_str(&value).ok())
}

pub(super) async fn totals(
    storage: &AnyConnection,
    live: &[RoomRecord],
    cutoff: u64,
) -> laravel::Result<HistoryTotals> {
    let cutoff = cutoff as i64;
    let ids = live.iter().map(|record| record.id.as_str()).collect::<Vec<_>>();
    let row = if ids.is_empty() {
        db::query!(storage, "SELECT COUNT(*) AS rooms, COALESCE(SUM(watched_ms), 0) AS watched_ms FROM watch_room_history WHERE updated_at_ms >= {cutoff}").select_one().await?
    } else {
        db::query!(storage, "SELECT COUNT(*) AS rooms, COALESCE(SUM(watched_ms), 0) AS watched_ms FROM watch_room_history WHERE updated_at_ms >= {cutoff} AND id NOT IN ({...ids})").select_one().await?
    }.expect("aggregate returns a row");
    Ok(HistoryTotals {
        rooms: row.try_get::<i64>("rooms")? as u64 + live.len() as u64,
        watched_ms: row.try_get::<i64>("watched_ms")? as u64 + live.iter().map(|room| room.watched_ms).sum::<u64>(),
    })
}
