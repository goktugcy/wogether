use laravel::db::AnyTransaction;

pub async fn migrate(tx: &mut AnyTransaction<'_>) -> laravel::Result<()> {
    tx.schema()
        .create("watch_room_checkpoints", |table| {
            table.string("id").primary();
            table.long_text("state");
        })
        .await
}
