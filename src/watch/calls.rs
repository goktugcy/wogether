use crate::config::watch::Watch;
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use hmac::{Hmac, KeyInit, Mac};
use laravel::http::client;
use serde_json::{Value, json};
use sha2::Sha256;
use std::{sync::Arc, time::Duration};
use url::Url;

pub(super) struct Calls {
    pub(super) url: Url,
    admin_url: Url,
    key: String,
    secret: String,
}

impl Calls {
    pub(super) fn configure(config: &Watch) -> Option<Arc<Self>> {
        let url = config
            .call_url
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty());
        let key = config
            .call_api_key
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty());
        let secret = config
            .call_api_secret
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty());
        let admin_url = config
            .call_admin_url
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty());
        if url.is_none() && key.is_none() && secret.is_none() && admin_url.is_none() {
            return None;
        }
        let configured = (|| {
            let url = origin(url?, &["ws", "wss"])?;
            if url.scheme() == "ws" && !matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]")) {
                return None;
            }
            let admin_url = if let Some(admin_url) = admin_url {
                origin(admin_url, &["http", "https"])?
            } else {
                let mut http = url.clone();
                http.set_scheme(if url.scheme() == "wss" { "https" } else { "http" })
                    .ok()?;
                http
            };
            Some(Arc::new(Self {
                url,
                admin_url,
                key: key?.into(),
                secret: secret?.into(),
            }))
        })();
        if configured.is_none() {
            tracing::warn!("Room calling disabled because the LiveKit configuration is incomplete or invalid");
        }
        configured
    }

    pub(super) fn access(&self, room: &str, identity: &str, name: &str, now: u64) -> String {
        self.sign(
            json!({
                "sub": identity,
                "name": name,
                "video": {
                    "room": format!("wogether-{room}"),
                    "roomJoin": true,
                    "canPublish": true,
                    "canSubscribe": true,
                    "canPublishData": false,
                    "canPublishSources": ["camera", "microphone"]
                }
            }),
            now,
        )
    }

    pub(super) fn remove(self: &Arc<Self>, room: &str, identity: &str, now: u64) {
        let room = format!("wogether-{room}");
        self.manage(
            "RemoveParticipant",
            json!({"room": room, "identity": identity}),
            json!({"roomAdmin": true, "room": room}),
            now,
        );
    }

    pub(super) fn close(self: &Arc<Self>, room: &str, now: u64) {
        self.manage(
            "DeleteRoom",
            json!({"room": format!("wogether-{room}")}),
            json!({"roomCreate": true}),
            now,
        );
    }

    fn manage(self: &Arc<Self>, method: &'static str, body: Value, grant: Value, now: u64) {
        let mut url = self.admin_url.clone();
        url.set_path(&format!("/twirp/livekit.RoomService/{method}"));
        let token = self.sign(json!({"video": grant}), now);
        laravel::task::spawn(async move {
            match client::post(url.as_str())
                .token(token)
                .json(&body)
                .timeout(Duration::from_secs(4))
                .await
            {
                Ok(response) if response.status().is_success() || response.status() == 404 => {}
                _ => tracing::warn!(operation = method, "LiveKit room cleanup failed"),
            }
        });
    }

    fn sign(&self, mut payload: Value, now: u64) -> String {
        let seconds = now / 1000;
        payload["iss"] = json!(self.key);
        payload["nbf"] = json!(seconds.saturating_sub(5));
        payload["exp"] = json!(seconds + 75);
        let header = URL_SAFE_NO_PAD.encode(br#"{"alg":"HS256","typ":"JWT"}"#);
        let claims = URL_SAFE_NO_PAD.encode(payload.to_string());
        let content = format!("{header}.{claims}");
        let mut mac = Hmac::<Sha256>::new_from_slice(self.secret.as_bytes()).expect("HMAC accepts any key length");
        mac.update(content.as_bytes());
        let signature = URL_SAFE_NO_PAD.encode(mac.finalize().into_bytes());
        format!("{content}.{signature}")
    }
}

fn origin(raw: &str, schemes: &[&str]) -> Option<Url> {
    let url = Url::parse(raw).ok()?;
    (schemes.contains(&url.scheme())
        && url.host().is_some()
        && url.username().is_empty()
        && url.password().is_none()
        && url.path() == "/"
        && url.query().is_none()
        && url.fragment().is_none())
    .then_some(url)
}
