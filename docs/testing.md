# Testing and troubleshooting

## Manual platform matrix

Use separate desktop browser profiles and legitimate streaming access. For cross-device tests use an HTTPS room server reachable from both devices. Test the extension package intended for each browser separately.

| Area | Netflix | YouTube | Disney+ |
| --- | --- | --- | --- |
| Entry point | Test a movie card, series card, hover preview, details UI, show page, and playback controls. Confirm which surfaces expose a canonical ID | Open a standard watch URL and look for the action in the native video actions | Check the button after the actions on a movie's and a series' details, then open a `/play/` page and look for the logo in the upper-right corner, also in fullscreen |
| Invitation | Create before playback and in the player. Join from an independent profile. Confirm each profile reaches the intended movie or episode | Create on one video and join from another profile. Confirm the canonical watch URL | Create in the player and join from a profile with a different resume point. Confirm the guest moves to the room position |
| Playback | Play, pause, seek both ways from both profiles. Change captions, volume, and audio separately | Play, pause, and seek both ways. Check theater and fullscreen modes | Play, pause, and seek both ways with the Disney+ controls in both profiles. Confirm each seek reaches the other profile |
| Buffering | Throttle one connection through browser developer tools. Pause intentionally during buffering. Confirm pause persists after recovery | Repeat with a second participant buffering. Verify an advertisement keeps its own timeline and blocks strict playback when detected | Throttle one connection. On the ad-supported plan, record what happens during an ad break |
| Navigation | Trigger next episode, reload, and use back/forward. Check for duplicate controls and stale IDs | Navigate across watch URLs, try playlist continuation, and verify live video shows an unavailable player state | Play the next episode, reload, and use back/forward. Check that the room follows the new `/play/` ID |
| Recovery | Disconnect a guest, reconnect within 90 seconds, or have the host remove them. Then restart the room server | Repeat and verify authoritative position, recent in-memory chat, and ownership transfer | Repeat the YouTube checks |

## Automated checks

The [Sync Engine 2.0 guide](sync-engine.md#reproducing-the-measurements) records current validation and reproduction commands. Its network simulation runs both source versions, and its resource probes are separate from platform playback tests.

Rust tests exercise membership, invitation revocation, origin policy, malformed input, rate limits, strict buffering, manual pause, stale revisions, duplicate commands, chat, guest reconnect, and ownership transfer over HTTP and WebSocket. TypeScript tests cover protocol validation, time extrapolation, authorization to a server origin, reconnect delays, and event suppression. Chromium end-to-end tests use a local media fixture for injection, invitation, playback, refresh, and fullscreen. The explicit live YouTube test reaches the real platform and can fail due to site variants, advertisements, autoplay, or network conditions.

## Validation record

A clean Chromium profile synchronized play and pause across two tabs of a public YouTube video. The controlled Chromium suite verified invitation joining, button deduplication, advertisement blocking of room playback, guest reload, fullscreen panel placement, and the Netflix adapter’s capability-checked player bridge. The signed-in Netflix playback and catalog surfaces require legitimate account access and manual validation. Firefox, Edge, and Opera packages were built and inspected, and the Chromium end-to-end suite passed with the Opera package loaded. Their runtime behavior in the browsers themselves, along with Brave, needs platform testing.

## Measurements

An Apple Silicon MacBook Air with eight CPU cores and 16 GB of RAM ran the development-build backend over loopback. With 64 WebSockets across 16 rooms for 60.62 seconds, the test delivered 4,272 chat messages at 70.5 deliveries per second. Chat latency was 3.26 ms p50, 6.85 ms p95, and 16.96 ms maximum. A separate two-client sample measured 0.26 ms from playback command to remote state and 0.16 ms from chat send to remote delivery. The combined backend and test clients peaked at 40.2 MiB RSS and used 1.28 seconds of user CPU and 0.32 seconds of system CPU.

In the live YouTube run, the two Chromium tabs differed by 220 ms shortly after playback began and 67 ms four seconds later. Production VPS throughput, multi-hour stability, and drift across independent networks remain unmeasured.

An ARM64 release image built with Podman. It initialized the SQLite schema on a persistent volume, served the capability endpoint, and served it again after a restart. The deployment workflow also builds for AMD64 in CI.

Reproduce the load run with `WATCH_LOAD_SECONDS=60 cargo test --test watch_socket local_loopback_load -- --ignored --nocapture`.

## Troubleshooting

- **Command is not defined.** On macOS, Herd and the Laravel Rust CLI can both provide `laravel`. Use `which -a laravel` and `laravel --version` to check the selected binary. The backend script invokes Cargo directly.
- **Database connection `postgres` uses an unsupported or disabled driver.** The watch server builds with SQLite. Use `./scripts/dev-server.sh` or root `npm run dev` to initialize the local SQLite database. For direct Cargo commands, update both `DB_CONNECTION` and `DATABASE_URL` in `.env` using the values from `.env.example`, then run the migrations and restart the server.
- **Missing Wogether button.** Reload the extension and the watch tab. Verify the exact platform hostname and a supported watch or title page. Netflix card anchors and the player interface vary by account and rollout.
- **Cannot connect.** Verify the server address from extension settings and check `/api/watch`. If using a proxy, verify WebSocket upgrade headers and the extension origin allowlist. Loopback addresses only work on the same device.
- **Waiting for participants.** Expand the participant list and check loading, buffering, ad, or disconnected status. Resume when every required participant is ready. The host can remove a stalled participant. If autoplay is blocked, enable playback in that tab.
- **Room paused to recover playback.** Adaptive mode temporarily holds the room for confirmed risk or a sustained interruption. Inspect participant readiness. Continuous mode lets healthy participants keep watching while one player recovers.
- **Synchronization unstable after returning to a tab.** The extension requests a new clock estimate and room snapshot when the tab wakes. After an expired membership, ask for a new invitation.
- **Firefox installation.** Use a temporary developer installation for this build. A signed artifact is required for an ordinary persistent Firefox installation.
- **Invitations after a restart.** Ask the host to create a new link. Existing room memberships reconnect during the grace period when a checkpoint is available.
