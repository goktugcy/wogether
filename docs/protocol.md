# WebSocket protocol v1

Connect to `/api/watch/socket` using the `wogether.v1` subprotocol. The server also accepts the previous `watch-together.v1` identifier so existing clients can reconnect. Production backends use WSS via TLS termination. The extension sends its browser extension origin. Application authentication occurs inside the socket before room operations.

Client frames have `v`, a bounded alphanumeric or hyphen-delimited `id`, and a typed `command`. Server frames have `v` and a typed `event`. Rust definitions and generated TypeScript are described in [Protocol generation](../protocol/README.md).

```json
{"v":1,"id":"f2b89478-c6ed-4cf0-9fda-d07128425133","command":{"type":"seek","revision":21,"position_ms":45000}}
```

| Command | Use |
| --- | --- |
| `create`, `join`, `resume` | Authenticate with a 32-byte random guest credential encoded as lowercase hex. Joining requires a valid invitation. Resuming requires an existing membership |
| `ping` | Measure RTT and server clock offset. Keep the established session active |
| `sync` | Request an authoritative snapshot |
| `call_access` | Request a LiveKit join credential for the current room and participant |
| `ready` | Report local readiness for the current canonical media |
| `update_profile` | Update the authenticated member's display name and preset avatar |
| `sync_profile` | Negotiate the optional engine and supply player capabilities |
| `sync_mode` | Host selects `strict`, `adaptive`, or `continuous` |
| `sync_health` | Share a bounded risk indicator and recent timing estimates |
| `start_ack` | Report the first observed progress for a scheduled start |
| `play`, `pause`, `seek` | Apply a transition using the last playback revision the client received. The server rejects it as `stale` only if another `play`, `pause`, `seek`, or media change succeeded after that revision. A successful seek of at least one second adds a chat notice with both positions |
| `media` | Host selects another media ID on the same platform |
| `invite`, `revoke` | Host requests or invalidates the current invitation |
| `settings`, `set_password`, `transfer`, `remove`, `close` | Host manages the room and its members |
| `leave` | End the current guest membership |
| `chat`, `typing` | Send plain-text chat or temporary typing status |
| `react` | Show one emoji, such as `🍿` or `👍🏽`, at a random position for members of the room |
| `schedule_break`, `start_break`, `end_break`, `cancel_break` | Set and manage a shared break. The planner or the host can start, end, or cancel it |
| `drift` | Report observed signed playback drift in milliseconds. Accepted from older clients; the current extension doesn't send it. |

`welcome` identifies the authenticated participant and delivers a room snapshot and recent history. `state` replaces the room snapshot, subject to its monotonically increasing serial. `ack` matches the command ID. `chat` delivers a message with a server-generated message ID and timestamp. `invite` carries a private token and expiry. `error` has an optional command ID and stable code. `closed` ends membership on the current connection. `pong` echoes the client timestamp and supplies server epoch time.

When a connected participant leaves, the server sends a system chat message with a null `participant_id` and a `departed_name` for localization. Older clients display the English `body`. For a disconnected participant, the server gives the connection two seconds to resume before it announces the departure. The participant can still resume within 90 seconds.

A playback revision changes when playback transitions or a playback operation succeeds. Other changes can advance the room serial independently. Time values and positions use milliseconds. Position is fixed when the phase is paused or blocked. When playing, advance by the non-negative difference between the estimated server time and the anchor timestamp.

When calls are configured, room snapshots include `calls_enabled: true`. The server sends `call_access` with the matching command ID, LiveKit URL, and short-lived token on the requesting member's socket. The extension passes the token to its call window. Media is exchanged through LiveKit.

Servers with live profiles advertise `profile_enabled: true` in room snapshots. An authenticated member can send `update_profile` with a display name of 1–32 Unicode characters and `avatar` set to a supported preset ID or null. A name that overlaps another member's name receives the room's usual numeric suffix. The server publishes the new name and optional avatar in `state.participants` without changing the playback revision or participant ID. The extension stores the chosen name and avatar in its general settings and applies them to supported open rooms and future sessions. Older clients can ignore the added fields. Older servers keep their original join-time display name behavior.

`schedule_break` takes `delay_minutes` (0–120, or null for a manual start), `end` (`timed` with 1–120 minutes, `manual`, or `until_host_resumes`), and an optional plain-text `note` of up to 240 characters. The server applies the pause and any timed resume. The planner or the host can end a `timed` or `manual` break. Only the host ends an `until_host_resumes` break. A planned break keeps an idle room open until the break ends. `break_notice` announces scheduling, start, end, and cancellation. The current plan appears in room snapshots for reconnecting members. Each `react` sends one transient `reaction` to the current room. The server accepts one emoji, including skin tones, flags, keycaps, and joined sequences, and rejects text with `invalid`. The original reactions travel as `heart`, `laugh`, `fire`, `clap`, `surprise`, and `party` so that extensions from 0.2.4 and earlier still show them. Reactions share the socket’s command rate limit, and delivery reserves space for playback and room updates.

The server accepts at most 4 KiB per client message, up to 256 sockets and 128 rooms. Each room supports 2–16 members. Invitations expire after 30 minutes and are invalid after a server restart or host revocation. Rooms expire after their configured lifetime, or after 45 minutes without room activity. Command deduplication retains the 128 most recent successful IDs per participant in memory. The chat contract is bounded at 400 Unicode code points per message and the most recent 40 unexpired messages.

An invitation uses `/join#<token>`. The fragment is passed from the user’s local browser UI to the extension and is exchanged on the authenticated transport. It stays out of the initial HTTP request and referrer. A guest with a valid invitation can join an open room, up to capacity. In a password-protected room, the join command also needs `password`. Missing and incorrect values return `password_required` and `incorrect_password`. Room hosts send `set_password` with a new value (4–72 bytes) or null to clear it. Room snapshots report `password_required`. Existing members resume with their existing credential. An IP blocked by the operator receives `banned` when it tries to authenticate.

## Optional Sync Engine 2.0

The capability endpoint and room snapshots advertise `sync_engine: 2`. A snapshot also includes `sync_mode` and includes `recovery_pause: true` during an Adaptive hold. Send new commands only after the capability appears in an authenticated `welcome` snapshot. Older servers retain the original `settings.strict` switch. Older clients can participate on newer servers through `ready` and the original playback commands. They ignore additive snapshot fields and continue honoring the authoritative phases. Adaptive and Continuous project `settings.strict: false`. An old host client can change the legacy flag to set the corresponding Strict or Continuous policy. The server persists an explicit mode in the room checkpoint.

| Command | Required fields and validation |
| --- | --- |
| `sync_profile` | `engine` must be 2. `capabilities` contains booleans for precise position and seeking, rate control, buffer and frame metrics, scheduled playback, playback state observation, ad detection, and remote-control-only clients. A remote-control-only profile cannot claim precise position, seek, rate, buffer, or frame support. Renegotiate after reconnect and when capabilities change. |
| `sync_mode` | `mode` is one of the three policies. The room host alone can change it. |
| `sync_health` | `revision`, `observed_at_ms` in estimated server time, `risk` boolean, `confidence` from 0 to 100, and `timing` (object or null). A risk requires a negotiated buffer-capable player and confidence ≥70. Timing includes integer `rtt_ms` ≤4,000, `jitter_ms` ≤1,000, `uncertainty_ms` ≤4,000, `command_ms` ≤2,000, and a `hidden` boolean. |
| `start_ack` | `revision` and `presented_at_ms` in estimated server time. Requires scheduled playback capability. Retains at most one accepted report per member and revision. |

The server discards obsolete revisions, observations older than four seconds, observations over 500 ms ahead, repeated observation times, and health reports arriving within 500 ms of the previous accepted one. Start acknowledgements must also be within two seconds of the scheduled anchor. Telemetry has no success acknowledgement or retry, and does not change playback intent. Malformed values and missing capability negotiation return `invalid` or `forbidden`. Ordinary commands continue to receive `ack` or `error`. A late or missing start acknowledgement only changes the available timing budget for a later start.

The `ping.client_ms` field is echoed intact. It is a correlation value in Engine 2.0, so it should never be used as a room timestamp. Pong time, playback anchors, and reported observations belong to the server's current monotonic epoch. A new connection re-estimates its clock and takes `welcome` as the room authority.
