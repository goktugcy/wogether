# Architecture

Laravel Rust 0.1.4 owns HTTP routing, configuration, the service container, scheduled room checkpoints, SQLite migrations, and process lifecycle. The same HTTP listener upgrades an Axum WebSocket route for the dedicated watch protocol. The Reverb integration in Laravel Rust serves the Pusher protocol. [Laravel Rust source](https://github.com/laravel/rust) · [Laravel Rust WebSocket documentation](https://laravel.com/rust/docs/websockets)

Each in-memory room serializes commands before publishing authoritative snapshots. SQLite checkpoints restore short-lived room metadata, playback, and hashed guest credentials. Invite tokens and chat stay in memory. The extension runs a WXT Manifest V3 background connection per active watch tab. The content script owns player observation and renders the React panel in a closed shadow root. The Netflix and Disney+ main-world bridges handle only bounded player operations and the player position, and have no room credentials or chat access.

## Playback

Playback intent is `pause` or `play`. The effective phase is waiting, paused, blocked, scheduled, or playing. The room tracks readiness per participant. Buffering, advertisements, player errors, media transitions, and disconnected participants block strict playback. The room advances from blocked to scheduled when required participants are ready, preserving manual pauses when temporary blockers clear. Strict mode starts enabled.

The server publishes a position in integer milliseconds, a reference timestamp, a playback revision and the operation identifier. The clock is anchored to monotonic elapsed time for each process. Sync Engine 2.0 estimates clock uncertainty, uses a bounded scheduling window, and observes local player and buffer health. The [engine guide](sync-engine.md) covers policies, fallback behavior, and benchmarks. Native volume, caption, and audio track choices stay on the device.

Expected native events from remote commands are matched against operation type, time window, and target position. Seek records last up to 8 seconds and accept landings within 1.5 seconds, because Netflix seeks can land late and slightly off target. Each matching seek consumes its own record once. A native seek that lands within a second of the room position is not sent. Joining clients wait for the server clock before aligning to a moving room. A local seek stays in place until the room acknowledges or rejects it. Readiness changes advance the playback revision without making a pending command stale. The server rejects a playback command only when another playback operation succeeded after the client's revision. The client asks for a fresh snapshot after rejection and retries a rejected local seek once with the new revision. Recovered participants receive the current state and recent unexpired messages.

The host can transfer ownership, remove participants, revoke invitations, change capacity, and control synchronization and permissions. If the host departs, the first still-connected participant in join order becomes host. A disconnected participant has a 90-second grace period. The room pauses in strict mode during that grace period. Expired disconnected participants are removed with a system message.

## Trust and performance

The extension grants permission to the selected room server after explicit interaction. The socket verifies extension origins, protocol version, credentials, and roles. The room service bounds concurrent sockets, room capacity, frame size, outgoing queues, retransmissions, chat retention, and send rate. Plain-text rendering and validation limit content injection. HTTPS and WSS terminate at the deployment edge.

The capability response exposes aggregate connections, rooms, WebSocket read errors, reconnections, buffering events, and the absolute drift that older extensions report. Optional extension diagnostics show clock uncertainty, synchronization status, buffer health, and player capabilities locally. Logs omit IP addresses, query strings, chat, raw credentials, and invitation tokens. When a room closes, its history keeps no participant names or IP addresses. See [Privacy](privacy.md).

Latency and drift depend on network conditions, browser throttling, the streaming player, and advertisement behavior. See [measured results](testing.md#measurements).
