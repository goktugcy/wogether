use laravel::time::ToSpan;
use laravel::{Application, foundation::ApplicationBuilder};

use crate::{config::watch::Watch, http::handlers::admin_session::AdminAccess, routes, watch::Rooms};

pub fn configure() -> ApplicationBuilder {
    Application::configure()
        .with_migrations(laravel::db::migrations!("database/migrations"))
        .with_middleware(|middleware, config| {
            let watch = config.section::<Watch>();
            if !watch.trusted_proxies.is_empty() {
                middleware.trust_proxies(
                    watch
                        .trusted_proxies
                        .iter()
                        .map(|proxy| proxy.trim())
                        .filter(|proxy| !proxy.is_empty() && *proxy != "*"),
                );
            }
        })
        .with_services(|services| {
            services.singleton(async |_| Rooms::load().await);
            services.singleton(async |_| AdminAccess::load().await);
        })
        .with_ticks(|ticks, _| {
            ticks
                .every(1.seconds(), Rooms::advance_breaks)
                .name("wogether-room-breaks")
                .when(|host| host.is_server());
            ticks
                .every(4.seconds(), Rooms::flush)
                .name("wogether-room-checkpoints")
                .when(|host| host.is_server())
                .immediately()
                .run_on_shutdown();
        })
        .with_routing(|routing, _| {
            routing.web(routes::web::routes).api(routes::api::routes).health("/up");
        })
}

pub fn create() -> Application {
    configure().create()
}
