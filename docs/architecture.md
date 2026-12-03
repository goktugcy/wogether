# Architecture

Laravel Rust 0.1.4 owns HTTP routing, configuration, the service container, scheduled room checkpoints, SQLite migrations, and process lifecycle. The same HTTP listener upgrades an Axum WebSocket route for the dedicated watch protocol. The Reverb integration in Laravel Rust serves the Pusher protocol. [Laravel Rust source](https://github.com/laravel/rust) · [Laravel Rust WebSocket documentation](https://laravel.com/rust/docs/websockets)

Each in-memory room serializes commands before publishing authoritative snapshots. SQLite checkpoints restore short-lived room metadata, playback, and hashed guest credentials. Invite tokens and chat stay in memory. The extension runs a WXT Manifest V3 background connection per active watch tab. The content script owns player observation and renders the React panel in a closed shadow root. Netflix’s main-world bridge handles only bounded player operations and has no room credentials or chat access.

## Playback

Playback intent is `pause` or `play`. The effective phase is waiting, paused, blocked, scheduled, or playing. The room tracks readiness per participant. Buffering, advertisements, player errors, media transitions, and disconnected participants block strict playback. The room advances from blocked to scheduled when required participants are ready, preserving manual pauses when temporary blockers clear. Strict mode starts enabled.

The server publishes a position in integer milliseconds, a reference timestamp, a playback revision and the operation identifier. The clock is anchored to monotonic elapsed time for each process. Clients use low round-trip samples to estimate clock offset. A scheduled start uses a 325 ms lead time. Each client extrapolates the target time, adjusts small drift with a limited rate change when supported, and uses bounded seeks for large drift. Native volume, caption, and audio track choices stay on the device.

Expected native events from remote commands are matched against operation type, time window, and target position. A matching remote seek consumes its suppression record once. Stale playback commands are rejected by revision. The client asks for a fresh snapshot after rejection. Recovered participants receive the current state and recent unexpired messages.

The host can transfer ownership, remove participants, revoke invitations, change capacity, and control synchronization and permissions. If the host departs, the first still-connected participant in join order becomes host. A disconnected participant has a 90-second grace period. The room pauses in strict mode during that grace period. Expired disconnected participants are removed with a system message.

## Trust and performance

The extension grants permission to the selected room server after explicit interaction. The socket verifies extension origins, protocol version, credentials, and roles. The room service bounds concurrent sockets, room capacity, frame size, outgoing queues, retransmissions, chat retention, and send rate. Plain-text rendering and validation limit content injection. HTTPS and WSS terminate at the deployment edge.

The capability response exposes aggregate connections, rooms, WebSocket read errors, reconnections, buffering events, and absolute drift. The extension’s diagnostics setting adds RTT and revision to the room panel. Logs omit chat, raw credentials, and invitation tokens.

Latency and drift depend on network conditions, browser throttling, the streaming player, and advertisement behavior. See [measured results](testing.md#measurements).
