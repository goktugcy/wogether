use laravel::testing::prelude::*;

const USERNAME: &str = "operator";
const PASSWORD: &str = "test-operator-password";

fn configured() -> Application {
    app::testing::configure()
        .with_envs([("WATCH_ADMIN_USERNAME", USERNAME), ("WATCH_ADMIN_PASSWORD", PASSWORD)])
        .create()
}

fn disabled() -> Application {
    app::testing::configure().with_env("WATCH_ADMIN_PASSWORD", "").create()
}

#[laravel::test(app = disabled)]
async fn admin_routes_are_disabled_without_an_operator_password(app: Application) {
    app.get("/admin").await.assert_not_found();
    app.get("/admin/login").await.assert_not_found();
}

#[laravel::test(app = configured)]
async fn the_operator_can_manage_ip_bans_and_room_defaults_from_a_session(app: Application) {
    let pages = [
        ("/admin", "Genel bakış"),
        ("/admin/rooms", "Açık odalar"),
        ("/admin/history", "Son izlenenler"),
        ("/admin/history/rooms", "Oda kayıtları"),
        ("/admin/bans", "Engellenen adresler"),
        ("/admin/settings", "Veri saklama"),
    ];
    for (page, _) in pages {
        app.get(page).await.assert_redirect_to("/admin/login");
    }
    app.post("/admin/bans")
        .form([("ip", "203.0.113.8")])
        .await
        .assert_redirect_to("/admin/login");
    app.get("/admin/login").await.assert_ok().assert_see("Yönetici girişi");
    for (username, password) in [(USERNAME, "wrong-operator-password"), ("admin", PASSWORD)] {
        let rejected = app
            .post("/admin/login")
            .form([("username", username), ("password", password)])
            .await;
        rejected.assert_see("Kullanıcı adı veya parola hatalı.");
        app.get("/admin")
            .with_cookies_from(&rejected)
            .await
            .assert_redirect_to("/admin/login");
    }
    let login = app
        .post("/admin/login")
        .form([("username", USERNAME), ("password", PASSWORD)])
        .await;
    login.assert_redirect_to("/admin");
    for (page, heading) in pages {
        app.get(page)
            .with_cookies_from(&login)
            .await
            .assert_ok()
            .assert_see(heading);
    }

    app.get("/admin")
        .with_cookies_from(&login)
        .await
        .assert_ok()
        .assert_header("cache-control", "no-store")
        .assert_see("Sunucu yönetimi")
        .assert_see("Disney+");
    app.post("/admin/bans")
        .with_cookies_from(&login)
        .form([("ip", "::ffff:203.0.113.8"), ("reason", "Repeated spam")])
        .await
        .assert_redirect_to("/admin/bans");
    app.get("/admin/bans?ip=203.0.113.8")
        .with_cookies_from(&login)
        .await
        .assert_ok()
        .assert_see("203.0.113.8")
        .assert_see("Repeated spam");
    app.post("/admin/bans/remove")
        .with_cookies_from(&login)
        .form([("ip", "203.0.113.8")])
        .await
        .assert_redirect_to("/admin/bans");
    app.get("/admin/bans")
        .with_cookies_from(&login)
        .await
        .assert_dont_see("Repeated spam");

    app.post("/admin/settings")
        .with_cookies_from(&login)
        .form([
            ("allow_room_creation", "false"),
            ("max_rooms", "27"),
            ("room_capacity", "4"),
            ("room_lifetime_minutes", "120"),
            ("strict_playback", "true"),
            ("host_only", "true"),
            ("history_retention_days", "14"),
            ("chat_retention_seconds", "300"),
        ])
        .await
        .assert_redirect_to("/admin/settings");
    app.get("/admin/settings")
        .with_cookies_from(&login)
        .await
        .assert_see("Sunucu ayarları kaydedildi.")
        .assert_dont_see("Engellenen adresler");
    app.get("/admin/history/rooms")
        .with_cookies_from(&login)
        .await
        .assert_see("Oda kayıtları son etkinlikten itibaren 14 gün saklanır.");
    app.get("/admin?ip=203.0.113.8")
        .with_cookies_from(&login)
        .await
        .assert_redirect_to("/admin/rooms?ip=203.0.113.8");

    let logout = app.post("/admin/logout").with_cookies_from(&login).await;
    logout.assert_redirect_to("/admin/login");
    app.get("/admin")
        .with_cookies_from(&logout)
        .await
        .assert_redirect_to("/admin/login");
}
