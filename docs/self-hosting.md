# Self-hosting

Use one Laravel Rust process per deployment and one persistent SQLite volume. WebSocket upgrades and HTTP use the same port. The extension talks directly to the selected room server.

Wogether has no public server, so every room runs on a server like yours. As its operator, you decide who uses it and are responsible for the data it processes. See [Running a server](privacy.md#running-a-server).

## One-command release installer

Download the Linux amd64 or arm64 installer from the [GitHub Release](https://github.com/goktugcy/wogether/releases/latest) and copy it to your server. Install Docker Engine and Docker Compose v2 on the server. The installer carries the Wogether image, so the server needs no GitHub access or container registry login to load it. Compare the file with the release's `SHA256SUMS` when verifying a download.

```sh
sh ./wogether-server-v0.2.10-linux-amd64.run --domain watch.example.com
```

Substitute the release filename and hostname. For public HTTPS, point that hostname to the server and allow TCP ports 80 and 443. The installer starts Caddy for certificates and proxying. Leave out `--domain` to listen at `http://127.0.0.1:8000` for local testing or an existing proxy. The installer accepts `--port` for the loopback port and `--directory` for the install path. It defaults to `${XDG_DATA_HOME:-$HOME/.local/share}/wogether`.

Run the installer in a terminal to use its setup wizard. A first installation asks for the domain (unless you pass `--domain`), the administrator username (default `admin`), and a 16–72 character administrator password. Leave the password empty to generate one. The installer writes the answers to `WATCH_DOMAIN`, `WATCH_ADMIN_USERNAME`, and `WATCH_ADMIN_PASSWORD` in the installation directory's private `.env` file. Passwords cannot contain `'` or `\`, because `.env` stores them single-quoted. When you run the installer again on an existing installation, it offers to change the administrator credentials. Without a terminal, the installer asks nothing. It uses `--admin-user` (default `admin`) and generates the password.

Open `/admin` on the server origin and sign in with those credentials. Use the same origin as the server address in the browser extension.

### Server commands

The installer adds a `wogether` command. When the installer runs as root, it puts the command in `/usr/local/bin`. Otherwise, it uses `~/.local/bin`. If you installed with `sudo`, run the commands with `sudo` too.

| Command | Use |
| --- | --- |
| `wogether --status` | Show the containers, server address, and service health, and check that the server address responds |
| `wogether --update` | Download the latest release for the server architecture, verify it against `SHA256SUMS`, and install it. Use `wogether --update v0.2.3` to install a specific release |
| `wogether --update --idle` | Install the latest release only while no one is connected to the server |
| `wogether --auto-update` | Show whether automatic updates are on. Add `on` or `off` to change it |
| `wogether --restart` | Recreate the containers. Run it after editing `.env` |
| `wogether --logs` | Follow the container logs |
| `wogether --uninstall` | After confirmation, remove the containers, Wogether images, Docker volumes, installation directory, and command |
| `wogether --version` | Show the installed version |

An update replaces the application container while reusing `.env` and the SQLite volume. Compose runs migrations at startup. In a terminal, the update offers to change the administrator credentials. To upgrade without GitHub access from the server, run a downloaded installer with the same directory. Installations from version 0.2.2 and earlier don't include the command. Run a newer installer once to add it.

### Automatic updates

The installer turns on automatic updates. Every hour, a cron job runs `wogether --update --idle`. When GitHub has a newer release and no one is connected, it installs the release, so rooms in use are never interrupted. Each automatic update is logged to `update.log` in the installation directory. The job needs the `cron` package, which Debian and Ubuntu include. Pass `--no-auto-update` to the installer, or run `wogether --auto-update off`, to update only by hand. Later updates keep that choice. Installations from releases without automatic updates turn them on with their next update.

`wogether --uninstall` permanently deletes rooms, history, server settings, and TLS certificates. Add `--keep-data` to keep the Docker volumes. A later installation in the same directory uses them again. Without a terminal, add `--yes` to confirm. The installation directory also contains the same removal as `uninstall.sh`.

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
| `WATCH_ADMIN_USERNAME` | `admin` | Operator username for `/admin` |
| `WATCH_ADMIN_PASSWORD` | empty | Operator password for `/admin` (16–72 bytes) |
| `WATCH_TRUSTED_PROXIES` | unset for direct deployments | Comma-separated trusted reverse proxy IPs or CIDRs |
| `WATCH_CHAT_RETENTION_SECONDS` | `900` | Memory-only chat retention, clamped to 60–3600 seconds |
| `WATCH_LOG_LEVEL` | `info` | Compose application log level |
| `DATABASE_URL` | volume-local SQLite file | Custom SQLite URL for direct deployment |
| `APP_KEY` | generated and saved on first container startup | Laravel application key. Supply a secret through the deployment environment to override it |

`GET /up` is the Laravel liveness check. `GET /api/watch` checks that the room store initialized and reports protocol version and aggregate counters. A reverse proxy may restrict metrics access if desired, but the extension needs the capability endpoint for setup. SQLite startup migrations run before the container starts accepting requests.

### Voice and video

Room calls use LiveKit. Configure an existing LiveKit server in the Wogether installation directory's `.env`:

```dotenv
WATCH_CALL_URL=wss://rtc.example.com
WATCH_CALL_API_KEY=your-livekit-key
WATCH_CALL_API_SECRET=your-livekit-secret
```

Use a dedicated LiveKit project or instance for Wogether. The WebSocket address must be an origin reachable by every participant. Wogether uses the same host over HTTPS for room administration. Set `WATCH_CALL_ADMIN_URL` to a reachable HTTP(S) origin if that traffic should go through a private network instead. Keep the API secret on the server. The extension gets a short-lived credential scoped to one room and one participant.

After editing `.env`, run `wogether --restart`. Participants using an updated extension can open **Voice and video** from the room sidebar. The microphone and camera start off. Participants can close the call without leaving the watch room.

For self-hosted LiveKit, set up [trusted TLS and TURN](https://docs.livekit.io/transport/self-hosting/deployment/) and open the [LiveKit media ports](https://docs.livekit.io/transport/self-hosting/ports-firewall/). The Wogether HTTPS proxy serves the watch room API. LiveKit handles call traffic and relays media as needed. When Wogether removes a participant, it also requests removal from LiveKit. A previously issued self-hosted LiveKit join credential remains valid until it expires (up to 75 seconds).

## Administration

Set `WATCH_ADMIN_PASSWORD` to a strong password between 16 and 72 bytes in the server environment or local `.env` file. Set `WATCH_ADMIN_USERNAME` to choose the sign-in name. It defaults to `admin`. Restart the server and open `/admin` on the same origin as the room service. A blank or invalid password disables the admin routes. Compose applies migrations at startup. Direct installations should run `cargo run --locked -- migrate` before starting the updated server. Set the production application URL to the HTTPS origin so session cookies are secure.

If a reverse proxy terminates connections, configure `WATCH_TRUSTED_PROXIES` with the immediate proxy's IP or controlled CIDR. This lets Laravel resolve the participant's IP. Without trusted proxies, the panel shows the connecting peer's IP, which can be the proxy. Compose trusts its bundled Caddy's static address by default. If the default Docker subnet overlaps another network, set `WATCH_PROXY_SUBNET` and choose distinct `WATCH_CADDY_IP` and `WATCH_BACKEND_IP` addresses within it. To use a different reverse proxy in Compose, explicitly set `WATCH_TRUSTED_PROXIES`.

The dashboard lists active and recently watched rooms. Each room shows its content timeline, participants, connection IPs and timestamps, connected time, and playback duration. Playback duration measures elapsed synchronized playback time and excludes paused or blocked intervals and skipped portions. Room passwords are stored as hashes. Administrators can replace or remove them, change room settings, and close rooms. An IP ban removes matching participants from open rooms and blocks new room connections from that address, including reconnects.

Sync Engine 2.0 uses the same WebSocket route and SQLite volume. Update the server to make all three room modes available to updated extensions. Legacy extensions remain usable. The extension asks for renewed privacy agreement before it sends the newly disclosed synchronization signals. An upgrade keeps the previous Strict setting unless a host changes the mode.

The dashboard also manages new room creation, concurrent room limits, default room capacity and lifetime, playback controls, and history and chat retention. These preferences are stored in SQLite. History defaults to 30 days from the room's last activity and starts when the updated server runs. Previously closed rooms cannot be reconstructed.

## Storage and recovery

The `watch-data` volume contains SQLite data and the generated application key. Protect it as private data. Stop the service before copying the volume, or use SQLite’s online backup mechanism with an authorized filesystem client. Back up both the SQLite file and `.app-key`. Restore to the same mount path and ensure the files are readable and writable by UID 10001. Restart with the same application version first and let the normal entrypoint run migrations when upgrading.

A four-second checkpoint restores room metadata, membership credentials stored as hashes, and playback position. A live room reconnects in a blocked state until participants report readiness. Intentional removals and room closure invalidate the old checkpoint before acknowledgment. Invitation links and chat are memory-only and expire on restart. A forced termination can lose recent room changes since the last checkpoint. Laravel flushes on graceful shutdown.

## Scale and limits

One process owns the rooms. Match deployment resources to observed workload. Refresh or coordinated updates should reconnect clients to the same authoritative server. A Redis-backed deployment would require owner election with fencing, ordered per-room writes, expiry coordination, and replayable state delivery. Redis Pub/Sub alone is insufficient for those guarantees.
