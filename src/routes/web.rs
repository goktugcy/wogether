use laravel::http::middleware::Throttle;
use laravel::prelude::*;

use crate::http::handlers::{admin, admin_session, privacy};

pub fn routes(route: &mut Router) {
    route.get("/join", crate::watch::join_page);
    route.get("/privacy", privacy::show);
    route
        .prefix("/admin")
        .middleware(admin_session::headers)
        .group(|route| {
            route.get("/login", admin_session::create);
            route
                .post("/login", admin_session::store)
                .middleware(Throttle::per_minute(5).bucket("admin-login"));
            route.middleware(admin_session::required).group(|route| {
                route.get("/", admin::index);
                route.get("/rooms", admin::rooms);
                route.get("/history", admin::watch_history);
                route.get("/history/rooms", admin::room_history);
                route.get("/bans", admin::bans);
                route.get("/settings", admin::settings);
                route.post("/logout", admin_session::destroy);
                route.post("/settings", admin::update);
                route.post("/bans", admin::store_ban);
                route.post("/bans/remove", admin::destroy_ban);
                route.get("/rooms/{id}", admin::show);
                route.post("/rooms/{id}/settings", admin::update_room);
                route.post("/rooms/{id}/password", admin::update_password);
                route.post("/rooms/{id}/password/remove", admin::destroy_password);
                route.post("/rooms/{id}/close", admin::destroy_room);
                route.post(
                    "/rooms/{id}/participants/{participant}/remove",
                    admin::destroy_participant,
                );
            });
        });
}
