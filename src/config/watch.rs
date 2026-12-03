use laravel::config::Section;

#[derive(Section)]
pub struct Watch {
    #[env("WATCH_EXTENSION_ORIGINS", separator = ",")]
    pub extension_origins: Vec<String>,
    #[env("WATCH_CHAT_RETENTION_SECONDS", default = 900)]
    pub chat_retention_seconds: u64,
    #[env("WATCH_ADMIN_PASSWORD")]
    pub admin_password: Option<String>,
    #[env("WATCH_TRUSTED_PROXIES", separator = ",")]
    pub trusted_proxies: Vec<String>,
}
