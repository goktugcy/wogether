use laravel::hash::{self, Password, PasswordHash};
use laravel::http::{Next, Request, Response, middleware};
use laravel::prelude::*;
use laravel::session::Session;
use sha2::{Digest, Sha256};

use crate::config::watch::Watch;

const SESSION_KEY: &str = "wogether_admin";

pub struct AdminAccess(Option<(PasswordHash, [u8; 32])>);

impl AdminAccess {
    pub async fn load() -> laravel::Result<Self> {
        let config = laravel::config();
        let config = config.section::<Watch>();
        let Some(password) = config
            .admin_password
            .as_deref()
            .filter(|value| (16..=72).contains(&value.len()))
        else {
            return Ok(Self(None));
        };
        let password = hash::make(password).await?;
        let marker = Sha256::digest(password.as_str().as_bytes()).into();
        Ok(Self(Some((password, marker))))
    }

    fn authenticated(&self, session: &Session) -> bool {
        self.0
            .as_ref()
            .is_some_and(|(_, marker)| session.get::<[u8; 32]>(SESSION_KEY).as_ref() == Some(marker))
    }
}

#[laravel::input]
#[validate(anyone)]
pub struct Login {
    #[validate(required)]
    password: Password,
}

#[middleware]
pub async fn headers(request: Request, next: Next) -> Response {
    next.run(request)
        .await
        .with_header("cache-control", "no-store")
        .with_header("referrer-policy", "no-referrer")
        .with_header("x-content-type-options", "nosniff")
        .with_header("content-security-policy", "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'")
}

#[middleware]
pub async fn required(
    access: Inject<AdminAccess>,
    session: Session,
    request: Request,
    next: Next,
) -> laravel::Result<Response> {
    if access.0.is_none() {
        laravel::abort!(404);
    }
    if !access.authenticated(&session) {
        return Ok(Redirect::to("/admin/login").into_response());
    }
    Ok(next.run(request).await)
}

pub async fn create(access: Inject<AdminAccess>, session: Session) -> laravel::Result<Response> {
    if access.0.is_none() {
        laravel::abort!(404);
    }
    if access.authenticated(&session) {
        return Ok(Redirect::to("/admin").into_response());
    }
    Ok(login(None))
}

pub async fn store(access: Inject<AdminAccess>, session: Session, form: Valid<Login>) -> laravel::Result<Response> {
    let Some((hash, marker)) = access.0.as_ref() else {
        laravel::abort!(404);
    };
    if !(16..=72).contains(&form.password.as_str().len()) || !hash::check(&form.password, hash).await {
        return Ok(login(Some("Yönetici parolası hatalı.")));
    }
    session.regenerate()?;
    session.put(SESSION_KEY, marker);
    Ok(Redirect::to("/admin").into_response())
}

pub async fn destroy(session: Session) -> laravel::Result<Redirect> {
    session.invalidate()?;
    Ok(Redirect::to("/admin/login"))
}

fn login(error: Option<&str>) -> Response {
    view("admin.login", data! { error }).into_response()
}
