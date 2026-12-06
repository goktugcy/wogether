use laravel::testing::prelude::*;

#[laravel::test]
async fn privacy_policy_is_public(app: Application) {
    app.get("/privacy")
        .await
        .assert_ok()
        .assert_see("Wogether privacy policy")
        .assert_see("emoji usage counts");
}
