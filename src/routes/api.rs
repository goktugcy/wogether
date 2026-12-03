use laravel::prelude::*;
use serde_json::json;

pub fn routes(route: &mut Router) {
    route.get("/version", async || Json(json!({ "laravel": laravel::VERSION })));
    route.get("/watch", crate::watch::capabilities);
    route.get("/watch/socket", crate::watch::connect);
}
