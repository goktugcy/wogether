use laravel::db::AnyTransaction;

pub async fn migrate(tx: &mut AnyTransaction<'_>) -> laravel::Result<()> {
    tx.schema().create("watch_room_history", |table| {
        table.string("id").primary();
        table.big_integer("updated_at_ms");
        table.big_integer("watched_ms");
        table.long_text("record");
        table.index(["updated_at_ms", "id"]);
    }).await?;

    tx.schema().create("watch_ip_bans", |table| {
        table.string("ip").primary();
        table.string("reason");
        table.big_integer("created_at_ms");
    }).await?;

    tx.schema().create("watch_server_settings", |table| {
        table.string("id").primary();
        table.text("settings");
    }).await
}
