use laravel::prelude::*;

pub fn routes(route: &mut Router) {
    route.get("/join", crate::watch::join_page);
}
