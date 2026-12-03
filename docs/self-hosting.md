# Self-hosting

Use one Laravel Rust process per deployment and one persistent SQLite volume. WebSocket upgrades and HTTP use the same port. The extension talks directly to the selected room server.

## Containers

Install Docker Engine and Docker Compose v2. Run `docker compose up --build -d` from the repository root. The service publishes port 8000 on loopback by default. `docker compose ps` shows readiness, and `docker compose logs watch` reads JSON logs. The image is built from the locked Rust dependency graph for the selected base-image architecture. Its process uses a non-root user.

For public access, point DNS at the server and allow TCP 80 and 443. The optional Caddy profile obtains and renews TLS certificates.

```sh
WATCH_DOMAIN=watch.example.com WATCH_PUBLIC_URL=https://watch.example.com \
  docker compose --profile tls up --build -d
```

Set the extension server address to the HTTPS origin. If using an existing reverse proxy, forward `/api/watch/socket` with WebSocket upgrades and preserve its `Origin` and `Sec-WebSocket-Protocol` headers. Set an idle timeout of at least 30 seconds. Forward the other routes normally. Bind the upstream to a private interface. Serve the public origin at the domain root.

| Setting | Default | Use |
| --- | --- | --- |
| `WATCH_PUBLIC_URL` | `http://127.0.0.1:8000` | External Laravel URL in Compose |
| `WATCH_PORT` | `8000` | Loopback host port in Compose or the local script |
| `WATCH_DOMAIN` | `localhost` | Host served by the optional TLS profile |
| `WATCH_EXTENSION_ORIGINS` | empty | Comma-separated exact extension origins. Empty accepts syntactically valid Chrome and Firefox extension origins |
| `WATCH_CHAT_RETENTION_SECONDS` | `900` | Memory-only chat retention, clamped to 60–3600 seconds |
| `WATCH_LOG_LEVEL` | `info` | Compose application log level |
| `DATABASE_URL` | volume-local SQLite file | Custom SQLite URL for direct deployment |
| `APP_KEY` | generated and saved on first container startup | Laravel application key. Supply a secret through the deployment environment to override it |

`GET /up` is the Laravel liveness check. `GET /api/watch` checks that the room store initialized and reports protocol version and aggregate counters. A reverse proxy may restrict metrics access if desired, but the extension needs the capability endpoint for setup. SQLite startup migrations run before the container starts accepting requests.

## Storage and recovery

The `watch-data` volume contains SQLite data and the generated application key. Protect it as private data. Stop the service before copying the volume, or use SQLite’s online backup mechanism with an authorized filesystem client. Back up both the SQLite file and `.app-key`. Restore to the same mount path and ensure the files are readable and writable by UID 10001. Restart with the same application version first and let the normal entrypoint run migrations when upgrading.

A four-second checkpoint restores room metadata, membership credentials stored as hashes, and playback position. A live room reconnects in a blocked state until participants report readiness. Intentional removals and room closure invalidate the old checkpoint before acknowledgment. Invitation links and chat are memory-only and expire on restart. A forced termination can lose recent room changes since the last checkpoint. Laravel flushes on graceful shutdown.

## Scale and limits

One process owns the rooms. Match deployment resources to observed workload. Refresh or coordinated updates should reconnect clients to the same authoritative server. A Redis-backed deployment would require owner election with fencing, ordered per-room writes, expiry coordination, and replayable state delivery. Redis Pub/Sub alone is insufficient for those guarantees.
