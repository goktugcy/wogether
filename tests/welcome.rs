use laravel::testing::prelude::*;

#[laravel::test]
async fn invitation_page_explains_how_to_join(app: Application) {
    app.get("/join").await.assert_ok().assert_see("Join a Wogether room");
}
