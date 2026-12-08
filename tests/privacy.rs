use laravel::testing::prelude::*;

#[laravel::test]
async fn privacy_policy_is_public(app: Application) {
    app.get("/privacy")
        .await
        .assert_ok()
        .assert_see("Wogether Privacy Policy")
        .assert_see("privacy@wogether.live")
        .assert_see("including the Limited Use requirements")
        .assert_see("Until the room closes")
        .assert_see("Kişisel Verileri Koruma Kurumu")
        .assert_see("Emoji usage counts")
        .assert_see("Wogether has no public or default room server")
        .assert_dont_see("watch.wogether.live");
}
