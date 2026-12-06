use axum::http::header;
use axum::response::{Html, IntoResponse, Response};

pub async fn show() -> Response {
    (
        [
            (header::CACHE_CONTROL, "public, max-age=3600"),
            (
                header::CONTENT_SECURITY_POLICY,
                "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
            ),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        ],
        Html(include_str!("../../../resources/views/privacy.html")),
    )
        .into_response()
}
