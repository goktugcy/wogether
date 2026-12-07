use laravel::db;
use laravel::testing::prelude::*;
use std::time::{SystemTime, UNIX_EPOCH};

const PASSWORD: &str = "test-operator-password";

fn with_admin() -> Application {
    app::testing::configure()
        .with_env("WATCH_ADMIN_PASSWORD", PASSWORD)
        .create()
}

#[laravel::test(app = with_admin)]
async fn closed_rooms_kept_from_earlier_versions_lose_names_and_ip_addresses(app: Application) -> laravel::Result<()> {
    let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_millis() as i64;
    let record = json!({
        "id": "earlier-room",
        "media": { "platform": "youtube", "id": "jNQXAC9IVRw" },
        "host_id": "host",
        "created_at_ms": now - 60_000,
        "updated_at_ms": now,
        "closed_at_ms": now,
        "close_reason": "All participants left.",
        "password_required": false,
        "settings": { "strict": true, "host_only": false, "capacity": 8, "lifetime_minutes": 240 },
        "watched_ms": 30_000,
        "participants": [{
            "id": "host", "name": "Earlier guest", "ip": "192.0.2.7",
            "joined_at_ms": now - 60_000, "last_seen_at_ms": now,
            "connected_ms": 60_000, "watched_ms": 30_000, "readiness": "ready", "connected": false
        }],
        "history": []
    })
    .to_string();
    db::query!("INSERT INTO watch_room_history (id, updated_at_ms, watched_ms, record) VALUES ('earlier-room', {now}, 30000, {record})")
        .insert()
        .await?;

    let login = app
        .post("/admin/login")
        .form([("username", "admin"), ("password", PASSWORD)])
        .await;
    app.get("/admin/rooms/earlier-room")
        .with_cookies_from(&login)
        .await
        .assert_ok()
        .assert_see("Anonim katılımcı")
        .assert_see("jNQXAC9IVRw")
        .assert_dont_see("Earlier guest")
        .assert_dont_see("192.0.2.7");

    let stored: String = db::query!("SELECT record FROM watch_room_history WHERE id = 'earlier-room'")
        .select_one()
        .await?
        .expect("the record stays")
        .try_get("record")?;
    assert!(!stored.contains("Earlier guest") && !stored.contains("192.0.2.7"));
    Ok(())
}
