use laravel::time::ToSpan;
use laravel::{Application, foundation::ApplicationBuilder};

use crate::{routes, watch::Rooms};

pub fn configure() -> ApplicationBuilder {
    Application::configure()
        .with_migrations(laravel::db::migrations!("database/migrations"))
        .with_services(|services| {
            services.singleton(async |_| Rooms::load().await);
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
